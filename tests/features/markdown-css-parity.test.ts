/** @vitest-environment happy-dom */
/**
 * markdown が**出しているもの に CSS が在る**か。
 *
 * 🔴 **この検査は 2026-08-05 に作り直した。** 前の版はソースの
 * `class="…"` リテラルを正規表現で拾っていたので、
 *
 *   - `attrJoin('class', 'pkc-task-item')` のように**属性 API で付ける** class
 *   - `'pkc-section-callout' + knownClass` のように**組み立てる** class
 *   - `csv-table.ts` / `html-sandbox.ts` など**別ファイル**が出す class
 *   - `data-pkc-align` のように **class ですらない**見た目の鍵
 *
 * が丸ごと視界の外にあり、**19 個に CSS が 1 行も無いまま green** だった
 * (user 報告「PKC-Markdown のレンダリングができていない」の主因)。
 *
 * 直し方の要点は「**ソースの書き方ではなく、実際に出た HTML を見る**」こと。
 * 代表入力を本物の `renderMarkdown` に通し、返った DOM を歩いて拾う。
 *
 * ⚠ 空振り防止は「N 個以上出ている」ではなく「**代表的なものが実際に載っている**」で
 * 置く(CLAUDE.md「ガードは代替物で満たせない条件にする」)── 件数は
 * 無関係な class が増えるだけで満たされてしまう。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderMarkdown } from '@features/markdown/markdown-render';
import { extractBodyCss, parseRules } from '../../build/body-css';

/**
 * ⚠ **コメントを剥いでから走査する**。剥がないと、コメントに書いた
 * 「`.pkc-toc` は誰も出していない」という**説明文そのもの**が規則として拾われ、
 * 「規則が在る」「誰も出さない規則が在る」の両方を偽で満たす(実際に踏んだ)。
 */
const CSS = readFileSync('src/styles/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/**
 * 🔴 **配る HTML に実際に載る `<style>` の中身**を組み立てる(2026-08-07)。
 *
 * ソースの `${BODY_CSS}` を、抜き出し器の実出力で置き換える ── build がやることを
 * ここで再現する。⚠ **抜き出し器を呼ぶ**のが要点で、「焼いた分が在るはず」と
 * 決め打ちしない(焼き込みが死んだら、この関数の戻り値からも消える)。
 */
function shippedStyle(): string {
  const src = readFileSync('src/features/export/pkc3-html.ts', 'utf8');
  const m = /<style>([\s\S]*?)<\/style>/.exec(src);
  if (!m) throw new Error('書き出しの <style> が見つからない');
  const baked = extractBodyCss(CSS_RAW, TOKENS_RAW).css;
  if (!m[1]!.includes('${BODY_CSS}')) {
    throw new Error('書き出しの <style> に ${BODY_CSS} が無い(焼き込みの配線が変わった)');
  }
  return m[1]!.replace('${BODY_CSS}', baked);
}

const CSS_RAW = readFileSync('src/styles/app.css', 'utf8');
const TOKENS_RAW = readFileSync('src/styles/tokens.css', 'utf8');

/**
 * 代表入力。**方言を網羅する**ことがこの検査の効き目そのものなので、
 * 記法を足したらここにも足す(足さないと、その記法は誰にも守られない)。
 */
const CORPUS: ReadonlyArray<readonly [string, string]> = [
  ['見出しと段落', '# 見出し 1\n\n## 見出し 2\n\n### 見出し 3\n\n本文\n'],
  ['強調など', '**強**、*斜*、~~消~~、`コード`、==印==、==[red]色付き印==\n'],
  ['リンク', '[外](https://example.com)\n[内](#見出し-1)\n[e](entry:abc)\n[a](asset:k1)\n'],
  ['画像', '![図](asset:k1)\n'],
  // 🔴 既製の表(#1966 4-2)── 器を包む `.pkc-embed-view`
  ['既製の表', '```embed open-tasks\n```\n'],
  // ⚠ 外部の画像は**既定で読み込まない**(2026-08-06、user 裁定)── 器だけが残る
  //    ので、その器に CSS が在ることをここで守る(無いと寸法 0 で「消えた」に見える)
  ['外部の画像', '![外](https://example.com/x.png)\n'],
  ['箇条書き', '- a\n  - b\n- c\n\n1. x\n2. y\n'],
  ['タスク', '- [ ] やること\n- [x] 済んだこと\n'],
  ['表', '| a | b |\n|:--|--:|\n| 1 | 2 |\n'],
  // ⚠ 数式は**行の中**と**行頭の塊**で器が変わる(#707)── 片方だけだと、
  //    もう片方の規則が「誰も出さない」ままになる
  ['数式', '行の中は $E = mc^2$ です。\n\n$$\nx^2 + y^2 = z^2\n$$\n'],
  ['引用', '> 引用\n> > 入れ子\n'],
  ['コード', '```ts\nconst x = 1;\n```\n'],
  ['水平線と区切り', '---\n\n+++\n\n+++ {role=section}\n'],
  ['脚注', '本文[^a]\n\n[^a]: 注記\n'],
  ['ルビと圏点', '[[ruby:漢字|かんじ]] と [[em:重要]] と ^^強^^\n'],
  ['上下付き', ':sup:[2] と :sub:[3]\n'],
  ['簡易インライン', ':文字:bold,red,lg:\n'],
  // ⚠ **`<|` は「左」ではない**(2026-08-06 に註記を直した)。記法の正本
  //    (`PKC2: docs/development/notation-redesign-2026-05/01-notation-catalog.md` §1.4.2)は
  //    `|>` `<|` `|<` `>|` の**全 4 形を logical end** と定めており、「左」の行頭マーカーは
  //    §1.4.1 で**廃止**されている(左は frontmatter の direction か formal 形の仕事)。
  //    🔴 この誤った註記を根拠に実装を `start` へ変えてしまい、user の指摘で revert した ──
  //    **corpus の註記は実装より弱い出典**である(catalog が正本)。
  //    ⚠ 裁定 2026-08-08(Issue #103)で意味は「グローバルの寄せの反対側」に確定 ──
  //    属性は 4 形とも opposite(説明的な形の end とは別値。入れ替えは CSS)。
  ['行頭アライン', '||中央\n\n|>end\n\n<|end(typo 寛容)\n'],
  ['字下げと空行', '__ 段落の字下げ\n\n_\n\n_3\n'],
  ['callout(8 種)',
    [':::note\n注意\n:::', ':::tip\nヒント\n:::', ':::warning\n警告\n:::', ':::danger\n危険\n:::',
     ':::info\n情報\n:::', ':::caution\n用心\n:::', ':::important\n重要\n:::', ':::summary\n要約\n:::'
    ].join('\n\n') + '\n'],
  ['GFM alerts', '> [!NOTE]\n> 注意\n\n> [!WARNING]\n> 警告\n'],
  ['section / callout の別形', ':::section{role=body}\n本文\n:::\n\n:::callout{type=tip}\n中身\n:::\n'],
  ['admonition', ':::admonition{type=warning title=題}\n中身\n:::\n'],
  ['details', ':::details{summary=たたむ}\n中身\n:::\n'],
  ['figure と参照', ':::figure{#f1}\n![図](asset:k1)\n^^^ 図の題\n:::\n\n[@f1] を参照\n'],
  ['table ブロック', ':::table{#t1}\n| a |\n|---|\n| 1 |\n^^^ 表の題\n:::\n'],
  ['equation ブロック', ':::equation{#e1}\nE=mc^2\n^^^ 式の題\n:::\n'],
  ['quote ブロック', ':::quote{author=誰か year=2026 source=どこか}\n引用\n:::\n'],
  ['目次', '# a\n## b\n\n:::toc{depth=2}\n'],
  ['コメント', '%%行内%%\n\n%%%\nブロック\n%%%\n'],
  ['変数', '---\nvars:\n  x: 値\n---\n\n{{vars.x}} と {{vars.未定義}}\n'],
  ['csv fence', '```csv\n列A,列B\n1,2\n```\n'],
  // 🔴 入力欄の定義(#1456)── 欄 / 値の表 / 定義の誤り の 3 つの姿(押せる面と押せない面)で器を全部出す
  [
    '入力欄(yaml form)',
    '```yaml form\ntitle: 日報\ntable: 日報一覧\nfields:\n  - name: 氏名\n    required: true\n  - name: 済\n    type: checkbox\n  - name: 持ち物\n    type: checkbox-group\n    options: [PC, ペン]\n  - name: 開始\n    type: datetime\n```\n\n```yaml form\n- name: 空 白\n```\n',
  ],
  ['csv-render fence', '```csv-render\n列A,列B\n1,2\n```\n'],
  ['html fence', '```html-render\n<b>太字</b>\n```\n'],
  ['mermaid fence', '```mermaid\ngraph TD; A-->B;\n```\n'],
  // ⚠ 記法を足したらここにも足す(足さないとその記法は誰にも守られない)── #188
  [
    'chart fence',
    '```chart\n{"type":"bar","labels":["1月"],"datasets":[{"label":"売上","data":[10]}]}\n```\n',
  ],
  // 🔴 plotly / React(#528)── 器と原文の受け皿の CSS が誰にも出されなくならないように
  ['plotly fence', '```plotly\n{"data":[{"type":"bar","y":[1,2]}]}\n```\n'],
  // 🔴 3D シーン(v4.0 PR-12)── 器と原文の受け皿の CSS が誰にも出されなくならないように
  ['3d fence', '```3d\n{"objects":[{"type":"box"}]}\n```\n'],
  // 🔴 GPU で直接描くグラフ(v4.1 PR-7)── 器と原文の受け皿の CSS が誰にも出されなくならないように
  ['chart live fence', '```chart live\n{"type":"line","datasets":[{"label":"温度","data":[1,2]}]}\n```\n'],
  ['react fence', '```react\nexport default function App(){ return <b>x</b>; }\n```\n'],
  ['カード埋め込み', '@[card](entry:abc)\n'],
  // 🔴 本文の中に書いたタグ行(#550 段③)── バッジの CSS が誰にも当たらないと、
  //    user が「バッジ化して欲しい」と言ったものが**ただの文字で出る**
  ['本文の中のタグ', '#買い物 #家事\n'],
  ['本文の取り込み', '![別のノート](entry:abc)\n'],
  ['format ブロック', ':::format{class=highlight indent=2 align=center}\n中身\n:::\n'],
  // 🔴 板の塊(#283 P4)── `.pkc-place` は user が書く class だが、
  //    位置の CSS(絶対配置)が誰にも当たらないと板ごと壊れるので corpus で数える
  ['板(自由配置)', ':::format{.pkc-place x=40 y=40 w=320 h=200}\n付箋\n:::\n'],
  // 🔴 板どうしを繋ぐ線の宣言(#530 段③a)── `.pkc-line` も user が書く class だが、
  //    **この塊を隠す規則**が当たらないと「指すだけの塊」が本文にそのまま出る
  //    (中身を持たないので、画面には空の箱が 1 つ増えたようにしか見えない)
  ['板どうしをつなぐ線', ':::format{#a .pkc-line to=b}\n線\n:::\n'],
  ['region ブロック', ':::frontmatter\nメタ\n:::\n\n:::body\n本体\n:::\n'],
  // ⚠ **AI が書きがちな崩れ形**(寛容 parse。PKC2005〜2008)も見た目を持つ ──
  //    崩れて入ってきた文書が素のまま出ると、user は「壊れた」と読む
  ['崩れ形(寛容 parse)',
    ':lead:[導入]\n\n:spacing:{size=2}\n\n:align:{position=center}\n\n次の段落\n\n:quote:{attribution=誰か}\n\n文中に :align:{position=end} が混ざった段落\n'],
];

/** **何も描かれないのが正しい**入力(理由を書かずに足さない)。 */
const RENDERS_NOTHING: ReadonlySet<string> = new Set([
  'コメント', // `%%…%%` / `%%%…%%%` は render 時に消えるのが仕様
]);

/** 実際に出た HTML から、見た目の鍵になるものを拾う。 */
function emitted(): { classes: Set<string>; attrs: Set<string>; empty: string[] } {
  const classes = new Set<string>();
  const attrs = new Set<string>();
  const empty: string[] = [];
  const host = document.createElement('div');
  /**
   * 🔴 **押せる面の姿も数える**(#418 段①で足した)。
   *
   * ⚠ 素の `renderMarkdown` だけを見ていると、**押せる面にしか出ない印**
   *   (表の行・列の口)が「誰も出さない規則」に見え、逆に**規則を消しても
   *   気づけない**。読む面は `interactiveTasks` / `interactiveCells` を
   *   渡して描くので、corpus もその姿を通す。
   */
  const MODES: ReadonlyArray<Parameters<typeof renderMarkdown>[1]> = [
    {},
    { interactiveTasks: true, interactiveCells: true },
    // 🔴 コード枠の ✎(#1044 段3)── 押せる面にしか出ない印なので、これが無いと
    //   「誰も出さない規則」に見え、逆に規則を消しても気づけない(上の docstring と同じ理由)。
    { interactiveCodeBlocks: true },
    // 🔴 入力欄の欄と押す口(#1456)── 押せる面にしか出ない器なので、これが無いと「誰も出さない規則」に見える
    { interactiveForms: true, vars: { 持ち物: 'PC, 旧', 開始: '来週' } },
  ];
  for (const [name, src] of CORPUS) {
    const html = MODES.map((m) => renderMarkdown(src, m)).join('');
    host.innerHTML = html;
    // ⚠ 何も生まなかった入力は**この検査の穴**(記法が消えたことに気づけない)
    if (host.children.length === 0 && !RENDERS_NOTHING.has(name)) empty.push(name);
    for (const el of host.querySelectorAll('*')) {
      for (const c of el.classList) {
        // markdown 由来のものだけ(コード色分けの `pkc-tok-*` は別の仕組み)
        if (/^(pkc-|footnote)/.test(c) && !c.startsWith('pkc-tok-')) classes.add(c);
      }
      for (const a of el.attributes) {
        if (a.name.startsWith('data-pkc-')) attrs.add(a.name);
      }
    }
  }
  return { classes, attrs, empty };
}

/** `app.css` が言及している class / 属性。 */
function styled(): { classes: Set<string>; attrs: Set<string> } {
  const classes = new Set<string>();
  for (const m of CSS.matchAll(/\.((?:pkc-|footnote)[a-z0-9-]*)/g)) classes.add(m[1]!);
  const attrs = new Set<string>();
  // ⚠ **名前の直後が `=` か `]`** であることを要求する。前方一致で拾うと、
  //    `[data-pkc-alignX=…]` のような別名でも `data-pkc-align` が在ることになり、
  //    規則を壊す変異が素通りする(変異試験 C3 で実証)
  for (const m of CSS.matchAll(/\[(data-pkc-[a-z-]+)(?=[\]=])/g)) attrs.add(m[1]!);
  return { classes, attrs };
}

/**
 * 規則を持たなくてよいもの。**理由を書かずに足さない** ── ここが
 * 「例外を足せば通る」抜け道になると、この検査は何も守らなくなる。
 */
/**
 * 🔴 **markdown の外で作られる印**(#418 段①)── CSS は在るが、描画物には出ない。
 *
 * ⚠ 素通しにすると「誰も出さない規則」の検査に**穴が開く**ので、
 *   **出している file を名指しさせる**:その file から消えたら、この検査が落ちる。
 * 🔑 つまり免除ではなく、**別の場所を見る**という指示である。
 */
const STYLED_ELSEWHERE: Readonly<Record<string, string>> = {
  // React の囲みを描く隔離した枠(#528 ②)。描いた後に、見えたときに adapter が器へ置く(markdown は placeholder まで)
  'pkc-react-frame': 'src/adapter/ui/render/react-sandbox.ts',
  // ウィジェットの箱と「状態を初期化」のバー(PR-07)。見えたときに adapter が器へ置く
  'pkc-widget-frame': 'src/adapter/ui/render/widget-bridge.ts',
  'pkc-widget-bar': 'src/adapter/ui/render/widget-bridge.ts',
  // 添付 HTML ウィジェットの案内帯(#2090 ②)── 箱が CSP で止めたと申告したときに adapter が器へ置く
  'pkc-widget-perm-notice': 'src/adapter/ui/render/widget-bridge.ts',
  // 🔑 ウィジェットのファイルの入出力の確認バー(#2097)
  'pkc-widget-io-bar': 'src/adapter/ui/render/widget-io-bar.ts',
  'pkc-widget-io-text': 'src/adapter/ui/render/widget-io-bar.ts',
  'pkc-widget-io-risk': 'src/adapter/ui/render/widget-io-bar.ts',
  'pkc-widget-io-actions': 'src/adapter/ui/render/widget-io-bar.ts',
  'pkc-widget-io-list': 'src/adapter/ui/render/widget-io-bar.ts',
  'pkc-widget-io-item': 'src/adapter/ui/render/widget-io-bar.ts',
  // 設定画面の「添付 HTML ウィジェットの追加権限」の権限名(#2090 ②)
  'pkc-widget-permission-badge': 'src/adapter/ui/render/settings/widget-permissions.ts',
  // 3D ビューア(v4.0 PR-12)。` ```3d ` の器と添付の 3D モデルの面に、adapter が描いた後に置く(markdown は placeholder まで)
  'pkc-3d-viewer': 'src/adapter/ui/render/viewer-3d.ts',
  'pkc-3d-toolbar': 'src/adapter/ui/render/viewer-3d.ts',
  'pkc-3d-info': 'src/adapter/ui/render/viewer-3d.ts',
  'pkc-3d-infos': 'src/adapter/ui/render/viewer-3d.ts',
  'pkc-3d-btn': 'src/adapter/ui/render/viewer-3d.ts',
  'pkc-3d-stage': 'src/adapter/ui/render/viewer-3d.ts',
  'pkc-3d-labels': 'src/adapter/ui/render/viewer-3d.ts',
  'pkc-3d-label': 'src/adapter/ui/render/viewer-3d.ts',
  'pkc-3d-card': 'src/adapter/ui/render/viewer-3d.ts',
  'pkc-3d-note': 'src/adapter/ui/render/viewer-3d.ts',
  'pkc-3d-canvas2d': 'src/adapter/ui/render/viewer-3d.ts',
  // GPU で直接描くグラフ(v4.1 PR-7、#2095)。` ```chart live ` などの器に、adapter が描いた後に置く(markdown は placeholder まで)
  'pkc-gpu-chart': 'src/adapter/ui/render/gpu-chart.ts',
  'pkc-gpu-chart-bar': 'src/adapter/ui/render/gpu-chart.ts',
  'pkc-gpu-chart-btn': 'src/adapter/ui/render/gpu-chart.ts',
  'pkc-gpu-chart-info': 'src/adapter/ui/render/gpu-chart.ts',
  'pkc-gpu-chart-note': 'src/adapter/ui/render/gpu-chart.ts',
  'pkc-gpu-chart-overlay': 'src/adapter/ui/render/gpu-chart.ts',
  'pkc-gpu-chart-spacer': 'src/adapter/ui/render/gpu-chart-bound.ts',
  'pkc-gpu-chart-stage': 'src/adapter/ui/render/gpu-chart.ts',
  'pkc-gpu-chart-title': 'src/adapter/ui/render/gpu-chart.ts',
  'pkc-gpu-chart-bind': 'src/adapter/ui/render/gpu-chart-bound.ts',
  // 🔴 縮小 ⇄ 実サイズ(v4.2 PR-1)── 連動グラフの縮小の枠と「クリックで実サイズ表示」の字
  'pkc-gpu-chart-viewport': 'src/adapter/ui/render/gpu-chart-bound.ts',
  'pkc-gpu-chart-compact-hint': 'src/adapter/ui/render/gpu-chart-bound.ts',
  // 🔴 縮小中の「別ウィンドウ」(v4.2 PR-9 ②)── 連動の行に adapter が置く
  'pkc-gpu-chart-popout-compact': 'src/adapter/ui/render/gpu-chart-popout-link.ts',
  // 🔴 編集プレビューの注記(v4.2 PR-9 ④)── 添付 HTML を埋めたときに adapter が器へ置く
  'pkc-widget-preview-note': 'src/adapter/ui/render/fence-asset-hydrate.ts',
  'pkc-gpu-chart-bind-label': 'src/adapter/ui/render/gpu-chart-bound.ts',
  'pkc-gpu-chart-sticky': 'src/adapter/ui/render/gpu-chart-bound.ts',
  'pkc-gpu-chart-empty': 'src/adapter/ui/render/gpu-chart.ts',
  'pkc-gpu-chart-print-img': 'src/adapter/ui/render/gpu-chart.ts',
  // GPU グラフの別ウィンドウ(v4.1 PR-9)── 別ウィンドウの画面だけが出す
  'pkc-chart-popout': 'src/adapter/ui/render/chart-popout-window.ts',
  'pkc-chart-popout-bind': 'src/adapter/ui/render/chart-popout-window.ts',
  'pkc-chart-popout-head': 'src/adapter/ui/render/chart-popout-window.ts',
  'pkc-chart-popout-note': 'src/adapter/ui/render/chart-popout-window.ts',
  'pkc-chart-popout-stage': 'src/adapter/ui/render/chart-popout-window.ts',
  'pkc-chart-popout-status': 'src/adapter/ui/render/chart-popout-window.ts',
  'pkc-chart-popout-title': 'src/adapter/ui/render/chart-popout-window.ts',
  // 保存つきの器の原文の受け皿(本体の読む面だけ ── `liveWidgets`。既定の描画では出ない)
  'pkc-widget-source': 'src/features/markdown/widget-bridge.ts',
  // 表のセルを押したときに binder が差し込む入力欄(#418 段①)
  'pkc-csv-cell-input': 'src/adapter/ui/actions/binder.ts',
  // 表のセルを打っている間だけ、升の右上に binder が差し込むセルの名前(B2 など。#1662 の 4)
  'pkc-csv-cell-name': 'src/adapter/ui/actions/binder.ts',
  /**
   * 本文の `![題名](entry:ノート#h/見出し)` を節の中身で置き換えた器(#1459 ①)。
   * ⚠ `renderMarkdown` が出すのは**展開前の器**(`pkc-transclusion-placeholder`)まで ── 節の中身は
   *   別のノートの本文なので、**描いた後に**展開する側が class を付け替える。
   */
  'pkc-section-embed': 'src/adapter/ui/render/section-embed.ts',
  /**
   * 読めなかった式の断り(#707。user 裁定 2026-09-06「打った字 + 式が読めません」)。
   * ⚠ `renderMarkdown` は**器と原文**しか出さない ── 読めたかどうかは
   *   KaTeX に投げてみるまで分からないので、断りは**描いた後に**差し込まれる。
   */
  'pkc-math-error': 'src/adapter/ui/render/math-hydrate.ts',
  /**
   * 本文の `[名前](asset:鍵)` の隣に置く再生機(#413 段②)。
   * ⚠ `renderMarkdown` はリンクまでしか作らない ── 中身(音か動画か)は
   *   添付を読むまで分からないので、器は**描いた後に**差し込まれる。
   * ⚠ **名指しするのは名前を持つ file** ── 器を作るのは `detail.ts` と
   *   `export/pkc3-html.ts` の 2 つで、どちらも**この定数**を読む(綴りを 2 つに
   *   割らないため)。⚠ だからこの検査は「字面が在るか」までしか言えない ──
   *   **本当に付いているか**は `tests/adapter/body-media.test.ts` と
   *   `tests/features/pkc3-html.test.ts` が実物で見る(弱いと自覚して使う)。
   */
  'pkc-body-media': 'src/features/asset/asset-preview-kind.ts',
  // 板の器の印(#283 P4)── 塊が 1 つでも在るとき adapter が host へ付ける
  'pkc-board-host': 'src/adapter/ui/render/place-board.ts',
  /**
   * 指で触る端末で「升は押すと打てます」と出す 1 行(#750 I2)。
   * ⚠ これは**本文の描画物である**が、`renderMarkdown` の既定では出ない ──
   *   出るのは `interactiveCells` を渡した面だけ(= 押せる面だけ)なので、
   *   既定で描く走査には現れない。
   */
  'pkc-cell-tap-hint': 'src/features/markdown/markdown-render.ts',
  /**
   * 本文の `@2026-10-15`(押すとその日のノートを開く。#1169)。
   * ⚠ これも**本文の描画物である**が、出るのは `interactiveDates` を渡した面だけ
   *   (= 受け手が居る読む面だけ)なので、既定で描く走査には現れない。
   *   書き出しの `<style>` に焼かれないよう、規則は `.pkc-md-rendered` を起点にしていない
   *   (`app.css` の注記)── だから `markdown-css-parity` の「書き出しに載る」検査の外である。
   */
  'pkc-date-link': 'src/features/markdown/markdown-render.ts',
  // 🔴 本文の `[[題名]]`(#1174 段②)。`pkc-date-link` と同じ ── `titleLinks` を渡した面だけに出る(規則は `[data-pkc-prose]` 起点)
  'pkc-title-link': 'src/features/markdown/markdown-render.ts',
  // 🔴 日付に見えるのに読めない `@…` の横の字(台帳 #1852 束 E1)。`pkc-date-link` と同じ ── `interactiveDates` の面だけに出る
  'pkc-date-warn': 'src/features/markdown/markdown-render.ts',
  // 🔴 文字起こしの行頭の時刻(#1232 段 b)。`pkc-date-link` と同じ ── `interactiveSeek` を渡した面だけに出る
  'pkc-seek-link': 'src/features/markdown/markdown-render.ts',
  // 🔴 文字起こしの行の「ノートへ引用」(#1966 4-3 ①)── 押せる面(`interactiveSeek`)だけで出す
  'pkc-seek-quote': 'src/features/markdown/markdown-render.ts',
  /**
   * 色コードの左の見本(#1224)。⚠ これも**本文の描画物である**が、出るのは `colorSwatches` を渡した面だけ
   *   (= 設定に従う読む面だけ)なので、既定で描く走査には現れない。
   *   規則は `[data-pkc-prose]` 起点で、書き出しの `<style>` に焼かれない(`app.css` の注記)。
   */
  'pkc-color-swatch': 'src/features/markdown/markdown-render.ts',
  /**
   * 指で触る端末で、「作る」が押せない理由を出す 1 行(#791 ③)。
   * ⚠ これは**本文の描画物ではない** ── 器(shell)が組み立てる帯の部品なので、
   *   `renderMarkdown` からは 1 度も出てこない。
   */
  'pkc-create-blocked-note': 'src/adapter/ui/render/shell.ts',
  // 🔴 内部リンクのホバープレビューカード(#1105)── リンクにマウスを重ねたときに出す浮遊カード
  'pkc-link-preview-card': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-header': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-archetype': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-date': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-chars': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-title': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-body': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-loading': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-empty-hint': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-not-found': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-foreign-desc': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-domain': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-url': 'src/adapter/ui/render/link-preview.ts',
  'pkc-link-preview-safe-hint': 'src/adapter/ui/render/link-preview.ts',
  // 🔴 画像・図のその場拡大ライトボックス(#1099)── 本文の画像を押したときに出す暗転拡大モーダル
  'pkc-lightbox-overlay': 'src/adapter/ui/render/lightbox.ts',
  'pkc-lightbox-backdrop': 'src/adapter/ui/render/lightbox.ts',
  'pkc-lightbox-container': 'src/adapter/ui/render/lightbox.ts',
  'pkc-lightbox-toolbar': 'src/adapter/ui/render/lightbox.ts',
  'pkc-lightbox-title': 'src/adapter/ui/render/lightbox.ts',
  'pkc-lightbox-actions': 'src/adapter/ui/render/lightbox.ts',
  'pkc-lightbox-btn': 'src/adapter/ui/render/lightbox.ts',
  'pkc-lightbox-open-win-btn': 'src/adapter/ui/render/lightbox.ts',
  'pkc-lightbox-close-btn': 'src/adapter/ui/render/lightbox.ts',
  'pkc-lightbox-content': 'src/adapter/ui/render/lightbox.ts',
  'pkc-lightbox-img': 'src/adapter/ui/render/lightbox.ts',
  // 🔴 ページ先頭へ戻るフローティングボタン(#1121)
  'pkc-back-to-top-container': 'src/adapter/ui/render/back-to-top.ts',
  'pkc-back-to-top': 'src/adapter/ui/render/back-to-top.ts',
  'pkc-back-to-top-icon': 'src/adapter/ui/render/back-to-top.ts',
  'pkc-visible': 'src/adapter/ui/render/back-to-top.ts',
  // 🔴 見出しアンカーリンクコピーボタン(#1124)
  'pkc-heading-anchor': 'src/adapter/ui/render/heading-anchor.ts',
  'pkc-copied': 'src/adapter/ui/render/heading-anchor.ts',
  // 🔴 読書進捗バー(#1125)
  'pkc-reading-progress': 'src/adapter/ui/render/reading-progress.ts',
  'pkc-reading-progress-bar': 'src/adapter/ui/render/reading-progress.ts',
  // 🔴 コードブロック言語バッジ(#1128)
  'pkc-code-lang': 'src/adapter/ui/render/code-lang.ts',
  // 🔴 クイック目次（ToC）ポップオーバー(#1130)
  'pkc-quick-toc': 'src/adapter/ui/render/quick-toc.ts',
  'pkc-quick-toc-btn': 'src/adapter/ui/render/quick-toc.ts',
  'pkc-quick-toc-icon': 'src/adapter/ui/render/quick-toc.ts',
  'pkc-quick-toc-label': 'src/adapter/ui/render/quick-toc.ts',
  'pkc-quick-toc-popover': 'src/adapter/ui/render/quick-toc.ts',
  'pkc-quick-toc-header': 'src/adapter/ui/render/quick-toc.ts',
  'pkc-quick-toc-title': 'src/adapter/ui/render/quick-toc.ts',
  'pkc-quick-toc-close': 'src/adapter/ui/render/quick-toc.ts',
  'pkc-quick-toc-list': 'src/adapter/ui/render/quick-toc.ts',
  // 🔴 「探す」から送ったときの「1/4 件 ‹ ›」の帯(#1102 段①)
  'pkc-search-jump': 'src/adapter/ui/render/search-jump.ts',
  'pkc-search-jump-count': 'src/adapter/ui/render/search-jump.ts',
  'pkc-search-jump-btn': 'src/adapter/ui/render/search-jump.ts',
  // 🔴 ノートの中だけを探す小さな欄(#1163 依頼 163)
  'pkc-note-find': 'src/adapter/ui/render/note-find.ts',
  'pkc-note-find-input': 'src/adapter/ui/render/note-find.ts',
  'pkc-note-find-count': 'src/adapter/ui/render/note-find.ts',
  'pkc-note-find-btn': 'src/adapter/ui/render/note-find.ts',
  'pkc-note-find-mark': 'src/adapter/ui/render/note-find.ts',
  'pkc-note-find-mark-current': 'src/adapter/ui/render/note-find.ts',
  // 🔴 読了目安時間バッジ(#1137)
  'pkc-reading-time': 'src/adapter/ui/render/reading-time.ts',
  'pkc-quick-toc-item': 'src/adapter/ui/render/quick-toc.ts',
  'pkc-quick-toc-link': 'src/adapter/ui/render/quick-toc.ts',
  // 🔴 コードブロック折りたたみ(#1139)
  'pkc-code-collapse-bar': 'src/adapter/ui/render/code-collapse.ts',
  'pkc-code-collapse-btn': 'src/adapter/ui/render/code-collapse.ts',
  'pkc-code-collapse-top-btn': 'src/adapter/ui/render/code-collapse.ts',
  // 🔴 テーブル列ソート(#1150)
  'pkc-table-sort-icon': 'src/adapter/ui/render/table-sort.ts',
  // 🔴 外部リンクインジケータ(#1152)
  'pkc-external-link-icon': 'src/adapter/ui/render/external-link.ts',
};

const NO_STYLE_NEEDED: Readonly<Record<string, string>> = {
  'pkc-md-rendered': '本文の器。中の要素に当てる起点で、自身は素のまま',
  'pkc-mermaid-placeholder': '器。状態は data-pkc-mermaid-state で見る',
  'pkc-chart-placeholder': '器。状態は data-pkc-chart-state で見る(#188)',
  'pkc-plotly-placeholder': '器。状態は data-pkc-plotly-state で見る(#528)',
  'pkc-react-placeholder': '器。状態は data-pkc-react-state で見る(#528)',
  'pkc-3d-placeholder': '器。状態は data-pkc-3d-state で見る(v4.0 PR-12)',
  'pkc-gpu-chart-placeholder': '器。状態は data-pkc-gpu-chart-state で見る(v4.1 PR-7)',
  'pkc-md-block': '器。中の切替や操作子に当てる起点',
  'pkc-render-slot': '描画面の器。隠す規則は切替側(:checked ~)に在る',
};

/**
 * 見た目の鍵として **CSS が要る** data 属性。
 * ⚠ ここは「拾えたもの全部」にしない ── `data-pkc-action` のように
 * 動作の鍵でしかないものまで CSS を要求すると、無意味な規則が増える。
 */
const ATTRS_NEEDING_CSS: readonly string[] = [
  'data-pkc-align', // 行頭アライン(center / end)+ formal の physical(left / right …)
  'data-pkc-indent', // 段落の字下げ
  'data-pkc-render-mode', // 切替の無い fence では原文を常に隠す
  // ⚠ `data-pkc-blank-count` はここに入れない ── 高さは **style 変数**
  //    (`--pkc-blank-count`)で渡す。属性は読み手向けの手掛かり。
  //    繋がっているかは下の「空行マーカーの高さ」で直接見る
  // ⚠ `data-pkc-mermaid-state` はここに入れない ── 付けるのは adapter(焼いた後)で
  //    `renderMarkdown` は出さない。この検査は**描画関数が出すもの**を見る
];

/**
 * 🔴 **class を持たない要素**も見る。方言が出すのは class 付きだけではない ──
 * `==印==` は素の `<mark>`、`[[ruby:…]]` は `<ruby>/<rt>` を出す。
 * class だけ数える検査では**この型は永久に見つからない**(実ブラウザ計測で判明:
 * `.pkc-inline-mark` には規則が在るのに `<mark>` は素のままだった)。
 * ⚠ 一般の要素(`p` / `ul` / `table`)は入れない ── 素のままで正しいものまで
 * 規則を要求すると、無意味な規則が増える。**方言が作る要素だけ**を挙げる。
 */
const DIALECT_ELEMENTS: readonly string[] = ['mark', 'rt'];

describe('markdown の描画物と CSS', () => {
  const out = emitted();

  it('🔴 この検査が空振りしていない(代表的なものが実際に出ている)', () => {
    // ⚠ 「N 個以上」では駄目 ── 無関係な class が増えるだけで満たされる。
    //    **代替物で満たせない条件**にする
    for (const c of [
      'pkc-section-callout',
      'pkc-section-note',
      'pkc-task-item',
      'pkc-inline-mark',
      'pkc-asset-link',
      'pkc-fig',
      'footnote-item',
      'pkc-render-source',
    ]) {
      expect(out.classes.has(c), `代表 class ${c} が corpus から出ていない`).toBe(true);
    }
    for (const a of ATTRS_NEEDING_CSS) {
      expect(out.attrs.has(a), `代表属性 ${a} が corpus から出ていない`).toBe(true);
    }
    // ⚠ 何も生まない入力があれば、その記法は**測れていない**
    expect(out.empty, `何も描かれない入力: ${out.empty.join(', ')}`).toEqual([]);
  });

  it('🔴 出している class に**全部** CSS が在る', () => {
    const have = styled().classes;
    const missing = [...out.classes]
      .filter((c) => !have.has(c) && !(c in NO_STYLE_NEEDED))
      .sort();
    expect(missing, `CSS の無い class(${missing.length} 件): ${missing.join(', ')}`).toEqual([]);
  });

  it('🔴 方言が作る要素(class 無し)にも CSS が在る', () => {
    const host = document.createElement('div');
    host.innerHTML = renderMarkdown('==印== と [[ruby:漢字|かんじ]]\n');
    for (const tag of DIALECT_ELEMENTS) {
      // 空振り防止 ── まず**本当に出ている**ことを確かめる
      expect(host.querySelector(tag), `${tag} が出ていない(この検査は空振り)`).not.toBeNull();
      // ⚠ **セレクタの独立したトークン**として要求する。`\b${tag}\b` だと
      //    `.pkc-inline-mark` の中の "mark" に当たって偽陽性になる
      //    (`-` は単語境界なので。変異試験 C4 で実証)
      const selectors = [...CSS.matchAll(/([^{}]+)\{/g)]
        .flatMap((m) => m[1]!.split(','))
        .map((x) => x.trim());
      const hit = selectors.some((sel) => new RegExp(`(^|\\s|>\\s*)${tag}$`).test(sel));
      expect(hit, `${tag} を指すセレクタが無い`).toBe(true);
    }
  });

  it('🔴 見た目の鍵になる data 属性に CSS が在る', () => {
    const have = styled().attrs;
    const missing = ATTRS_NEEDING_CSS.filter((a) => !have.has(a));
    expect(missing, `CSS の無い属性: ${missing.join(', ')}`).toEqual([]);
  });

  it('🔴 CSS に**誰も出さない** `pkc-*` の規則が残っていない', () => {
    // ⚠ 直したつもりで直っていないことの証拠になる(`.pkc-toc` がそれだった ──
    //    renderer が出すのは `pkc-toc-formal` / `pkc-toc-preview` なので当たらない)
    const orphan = [...styled().classes]
      .filter(
        (c) =>
          !out.classes.has(c) &&
          !c.startsWith('pkc-tok-') &&
          !(c in NO_STYLE_NEEDED) &&
          !(c in STYLED_ELSEWHERE),
      )
      .sort();
    expect(orphan, `誰も出さない規則(${orphan.length} 件): ${orphan.join(', ')}`).toEqual([]);
  });

  /**
   * 🔴 **逃がした印は、本当に誰かが出しているか**(#418 段①)。
   *
   * ⚠ 上の検査から外した印は、**外した理由ごと腐る** ── 出す側を消しても
   *   規則だけが残り、しかも検査は緑のままになる。名指しした file を実際に読む。
   */
  it('🔴 markdown の外で作る印は、その file が本当に出している', () => {
    for (const [cls, file] of Object.entries(STYLED_ELSEWHERE)) {
      const src = readFileSync(file, 'utf8');
      expect(src.includes(cls), `${cls} を出す所が ${file} に無い`).toBe(true);
      // ⚠ 空振り防止 ── CSS 側にも本当に在ることを見る(片方だけの検査にしない)
      expect(CSS, `${cls} の規則が CSS に無い`).toContain(cls);
    }
  });

  /**
   * 🔴 **描画の下に原文を出さない**。段⑳ 以前の実際の姿がこれで、
   * 「図は描いたら焼く」で得たきれいな 1 枚が直下の生ソースで台無しだった。
   */
  it('🔴 既定(`-both`)では原文が隠れ、切替で入れ替わる', () => {
    expect(CSS, '原文を隠す規則が無い').toContain('.pkc-render-source');
    // 向きは `copy-md-block.ts`(checked = ソース面)と一致していること
    expect(CSS).toMatch(/:not\(:checked\)\s*~\s*\.pkc-render-source/);
    expect(CSS).toMatch(/:checked\s*~\s*\.pkc-render-slot/);
    // `-render` は切替が無いので常に隠す
    expect(CSS).toContain("[data-pkc-render-mode='render'] > .pkc-render-source");
    // ⚠ 切替は `display: none` にしない(キーボードで到達できなくなる)
    const at = CSS.indexOf('.pkc-render-toggle-input {');
    expect(at, '切替の規則が無い').toBeGreaterThanOrEqual(0);
    expect(CSS.slice(at, CSS.indexOf('}', at))).not.toContain('display: none');
  });
});

/**
 * 🔴 **規則が在るのに繋がっていない**型の欠陥を直接見る。
 *
 * 「CSS が 0 行」を数える検査では**絶対に見つからない** ── 規則
 * (`height: calc(1.45em * var(--pkc-blank-count, 1))`)も属性
 * (`data-pkc-blank-count`)も在り、**変数に値が入っていない**だけだったので、
 * `_3` と `_1` が同じ高さになっていた。
 */
describe('空行マーカーの高さ', () => {
  const host = document.createElement('div');
  const blank = (src: string): HTMLElement | null => {
    host.innerHTML = renderMarkdown(src);
    return host.querySelector<HTMLElement>('.pkc-blank-line');
  };

  it('🔴 行数が style 変数に届いている(規則が読む値)', () => {
    const el = blank('前\n\n_3\n\n後\n');
    expect(el, '空行マーカーが出ていない').not.toBeNull();
    expect(el!.getAttribute('data-pkc-blank-count')).toBe('3');
    expect(el!.style.getPropertyValue('--pkc-blank-count').trim(), '高さの元が届いていない').toBe(
      '3',
    );
  });

  it('1 行のときも同じ経路で届く', () => {
    const el = blank('前\n\n_\n\n後\n');
    expect(el!.style.getPropertyValue('--pkc-blank-count').trim()).toBe('1');
  });

  it('CSS 側がその変数を読んでいる(片方だけ直すのを防ぐ)', () => {
    expect(CSS).toContain('var(--pkc-blank-count');
  });
});

/**
 * 🔴 **注意書きも読み幅の上限に従う**(2026-08-05、実ブラウザで気づいた)。
 *
 * 読み幅の上限は allow-list 方式(新しいブロックは「上限が掛からない」側に倒れる)。
 * その安全な既定のせいで、`:::note` などの箱だけが**全幅に伸びて**、
 * 周りの段落(42rem)と揃わなかった。⚠ 表・図・コードは対象外のままにする
 * (横に広いほど読めるので、そこは既定が正しい)。
 */
describe('読み幅の上限', () => {
  // ⚠ 起点は 2026-08-08(紙面フォーマット段 1)に `[data-pkc-prose]` へ移した ──
  //    読む面・添付の説明・分割プレビュー・ライブエディタ・書き出しが**同じ印**で
  //    名乗る(器の名前 field / region では 4 面を 1 本にまとめられなかった)
  const RULE = /\[data-pkc-prose\] > :is\(([^)]*)\)/;
  it('🔴 注意書きが対象に入っている', () => {
    const m = RULE.exec(CSS);
    expect(m, '読み幅の規則が見つからない').not.toBeNull();
    expect(m![1], '注意書きだけ全幅に伸びる').toContain('.pkc-section-callout');
  });
  it('表・図・コードは対象外のまま(横に広いほど読める)', () => {
    // ⚠ **項目ごとに厳密一致**で見る ── `toContain('pre')` は
    //    `.pkc-toc-preview` の "pre" に当たって偽陽性になる(実際に踏んだ)
    const items = RULE.exec(CSS)![1]!.split(',').map((x) => x.trim());
    for (const s of ['table', 'pre', 'figure', 'iframe']) {
      expect(items, `${s} に読み幅の上限が掛かっている`).not.toContain(s);
    }
  });

  /**
   * 🔴 **allow-list は等値で pin する**(2026-08-08 のレビューで実証)。
   * 上の 2 件は 23 項目のうち `.pkc-section-callout` の存在と 4 つの不在しか見ておらず、
   * 残る 18 項目は**どれを落としても全 test 緑**だった(`.pkc-details` を落とす変異で確認)。
   * 落ちた項目は「上限が掛からない側」に倒れるので、その箱だけ全幅に伸びて
   * 周りの段落と揃わない ── 2026-08-05 に実ブラウザで気づいた欠陥の**再発**である。
   * ⚠ 足すときも消すときもここが割れる(`KNOWN_DEAD` と同じ「忘れられない形」)。
   */
  it('🔴 対象の全量が動いていない(1 項目落ちても気づかない、を止める)', () => {
    const items = RULE.exec(CSS)![1]!.split(',').map((x) => x.trim());
    expect(items).toEqual([
      'p',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'ul',
      'ol',
      'dl',
      'blockquote',
      'hr',
      '.footnotes',
      '.pkc-details',
      '.pkc-format-block',
      '.pkc-toc-formal',
      '.pkc-toc-preview',
      '.pkc-section-break',
      '.pkc-blank-line',
      '.pkc-region-frontmatter',
      '.pkc-region-body',
      '.pkc-section-callout',
      '.pkc-fig-equation',
    ]);
  });

  /**
   * 🔴 **ライブエディタの生の行は allow-list に入れない**(2026-08-08 のレビューで
   * 直した)。スロットは押した塊を丸ごと置き換えるので、`:is(…)` に入れると
   * **表・コードを押した瞬間に編集欄が散文の幅へ縮む**(実測: 表 1036px に対し
   * 編集欄 672px、106 字の行が 2 行に折り返した)。
   * 🔑 別の 1 本にして、`row-swap.ts` が「置き換えた塊に上限が在ったか」で
   *    印(`data-pkc-row-prose`)を付ける ── 判定の正本は上の allow-list のまま。
   */
  it('🔴 生の行は別の規則で、印が付いたときだけ掛かる', () => {
    const items = RULE.exec(CSS)![1]!.split(',').map((x) => x.trim());
    expect(items, '生の行が allow-list に混ざっている(表の編集欄が縮む)').not.toContain(
      '[data-pkc-row-slot]',
    );
    const rows = parseRules(CSS).filter((r) => r.selector.includes('data-pkc-row-slot'));
    const capped = rows.filter((r) => /max-width:\s*var\(--read-w\)/.test(r.body));
    expect(capped.length, '生の行の読み幅の規則が 1 本でない').toBe(1);
    expect(
      capped[0]!.selector,
      '印が無くても掛かる(表・コードの編集欄まで縮む)',
    ).toContain('[data-pkc-row-prose]');
  });
});

/**
 * 🔴 **寄せの規則は 2 つの面に在る**(2026-08-06)── アプリ本体(`app.css`)と
 * **書き出した閲覧用 HTML**(`features/export/pkc3-html.ts` の inline style)。
 *
 * 直す前、書き出し側には align の規則が**1 行も無かった** ── `||中央` を書いた
 * 段落が、アプリでは中央なのに**配った HTML では左のまま**だった(属性は載っている
 * のに消費されていない)。⚠ CLAUDE.md「同じ判定が 2 か所に生えたら parity test を
 * 置く」の対象そのものである。
 *
 * ⚠ ここは**存在の parity** を見る(値の解決は実ブラウザの
 * `tests/smoke/document-globals.smoke.spec.ts` が computed 位置で見る)。
 */
describe('寄せの規則が 2 つの面に在る(書き出しだけ古くならない)', () => {
  /**
   * 🔴 **見るのは「配る `<style>` の中身」であって、ソースではない**(2026-08-07)。
   *
   * 直す前はここが `readFileSync('…/pkc3-html.ts')` で**ソース文字列**を読んでいた。
   * 本文の規則は build 時に焼かれる(`${BODY_CSS}` は展開前の placeholder)ので、
   * **焼いた 116 本は 1 バイトも入っていなかった** ── この test が「書き出し側」と
   * 呼んで見ていたのは `.b` の複製だけである。
   *
   * 実害: **焼き込みが丸ごと死んでも、この test は緑のまま**だった
   * (CLAUDE.md「検品する側・test する側も変異試験の対象にする」)。
   *
   * ⚠ **コメントを剥ぐ**。上の `CSS` は 2026-08-05 に剥ぐようにしたのに、
   *   こちらは剥いでいなかった ── 説明文が規則として拾われる同じ罠の反対側。
   */
  const VIEWER = shippedStyle().replace(/\/\*[\s\S]*?\*\//g, '');

  /**
   * 面ごとの書き方の違い(引用符・空白・末尾のセミコロン)を無視して比べる正規化。
   * ⚠ アプリ側は prettier が `;` を残し、書き出し側の inline CSS は詰めて書くので、
   *   `;}` を `}` へ寄せないと**同じ規則が別物に見える**。
   */
  const norm = (s: string): string =>
    s.replace(/['"]/g, '').replace(/\s+/g, '').replace(/;\}/g, '}');

  it('🔴 段落の寄せ(logical / physical / center / justify)が両面に在る', () => {
    for (const v of ['center', 'opposite', 'end', 'start', 'right', 'left', 'justify']) {
      expect(norm(CSS), `アプリ側に ${v} が無い`).toContain(`[data-pkc-align=${v}]`);
      expect(norm(VIEWER), `書き出し側に ${v} が無い`).toContain(`[data-pkc-align=${v}]`);
    }
  });

  it('🔴 文書 globals(縦書き / 宣言した既定の寄せ)が両面に在る', () => {
    for (const sel of [
      '[data-pkc-writing=vertical]',
      '[data-pkc-doc-align=left]',
      '[data-pkc-doc-align=right]',
      '[data-pkc-doc-align=center]',
    ]) {
      expect(norm(CSS), `アプリ側に ${sel} が無い`).toContain(sel);
      expect(norm(VIEWER), `書き出し側に ${sel} が無い`).toContain(sel);
    }
  });

  /**
   * 🔴 **縦書きは `direction` を `ltr` に固定する**(規約 §2.3.5)。
   * `vertical-rl` の inline 軸は垂直なので、`dir="rtl"` を残すと**本文が下から上へ**
   * 流れる ── 日本語の伝統的な縦書き宣言(`writing: vertical` + `direction: rtl`)が
   * まさにその組合せである。⚠ **両面**(配った HTML も `dir` を焼くので同じ穴)。
   */
  it('🔴 縦書きの `direction: ltr` 固定が両面に在る', () => {
    expect(norm(CSS), 'アプリ側に縦書きの direction 固定が無い').toContain(
      '[data-pkc-writing=vertical]{writing-mode:vertical-rl;direction:ltr}',
    );
    expect(norm(VIEWER), '書き出し側に縦書きの direction 固定が無い').toContain(
      '[data-pkc-writing=vertical]{writing-mode:vertical-rl;direction:ltr}',
    );
  });

  /**
   * 🔴 **縦書き × `top` / `bottom` の受け皿**。`document-globals.ts` の
   * `VERTICAL_ALIGNS` と `PHYSICAL_ALIGNS` は両方とも受理して属性まで出すのに、
   * 消費する規則が両面ゼロ = 黙った no-op だった(「text-align では表現できない」
   * という CSS の誤認が、そのコメントごと PKC2 から移植されていた)。
   */
  it('🔴 縦書き × top / bottom の規則が両面に在る(根も段落も)', () => {
    for (const sel of [
      '[data-pkc-writing=vertical][data-pkc-doc-align=top]',
      '[data-pkc-writing=vertical][data-pkc-doc-align=bottom]',
      '[data-pkc-writing=vertical][data-pkc-align=top]',
      '[data-pkc-writing=vertical][data-pkc-align=bottom]',
    ]) {
      expect(norm(CSS), `アプリ側に ${sel} が無い`).toContain(sel);
      expect(norm(VIEWER), `書き出し側に ${sel} が無い`).toContain(sel);
    }
  });

  /**
   * 🔴 **`align` による入れ替え規則が両面に在る**(user 裁定 2026-08-08、Issue #103
   * 「**|> も<|も|<も意味は同じ、グローバルの文字の寄せを反対にする**」)。
   *
   * 規約が 2 通りに書いていた件(① draft §2.3.6「宣言した既定の流れの反対側」/
   * ② canonical 3 本「logical end 固定」)は、裁定で **① を正**とした ──
   * それまでの実装(②)は裁定と逆。象形的な形は専用値 `data-pkc-align="opposite"` を
   * 出し(説明的な形 `align=end|start` とは**別の値** ── 潰すと寛容さを持たない
   * 説明的な形にまで反転が漏れる)、「宣言 align が flow start と逆の文書」でだけ
   * `opposite` の見え方を入れ替える。中央の文書では寄らない(`inherit`)。
   * ⚠ この test は 2026-08-06〜08 の間、「① を勢いで足し直さない門」として
   *   規則が**無い**ことを pin していた ── 裁定が出たので反転した。
   * ⚠ `norm` は空白を全部落とすので、下の字面は**子孫結合子の空白が消えた形**である
   *   (実セレクタは `…:not([dir='rtl']) [data-pkc-align='opposite']` の子孫)。
   * ⚠ center の無変換を含む網羅は `tests/features/align-swap-css.test.ts` が
   *   **等値**で見る ── ここは両面 parity(app.css と焼き込みの両方に在ること)。
   */
  it('🔴 `align` による入れ替え規則が**両面に在る**(user 裁定 2026-08-08)', () => {
    for (const rule of [
      // 横書き: 宣言 align が flow start と逆(ltr で right / rtl で left)
      '.pkc-md-rendered[data-pkc-doc-align=right]:not([dir=rtl])[data-pkc-align=opposite]{text-align:start}',
      '.pkc-md-rendered[data-pkc-doc-align=left][dir=rtl][data-pkc-align=opposite]{text-align:start}',
      // 縦書き: flow start は常に上(direction: ltr 固定)── 逆は bottom だけ
      '.pkc-md-rendered[data-pkc-writing=vertical][data-pkc-doc-align=bottom][data-pkc-align=opposite]{text-align:start}',
      // 中央には反対側が無い ── 寄らない
      '.pkc-md-rendered[data-pkc-doc-align=center][data-pkc-align=opposite]{text-align:inherit}',
    ]) {
      expect(norm(CSS), `アプリ側に入れ替え規則が無い: ${rule}`).toContain(rule);
      expect(norm(VIEWER), `書き出し側に入れ替え規則が無い: ${rule}`).toContain(rule);
    }
  });

  /**
   * 🔴 表のセルと図表キャプションは**文書既定の寄せを継承しない**。
   * ⚠ 直す前はアプリ側にセルの `text-align` が無く(= doc-align を継承)、
   *   配る HTML 側だけが `text-align:left` を持っていた ── `align: right` の文書で
   *   **アプリは右・配った HTML は左**。しかも `left` なので rtl でも左のままだった。
   */
  it('🔴 表のセル / 図表キャプションが両面で同じ向き(doc-align を継承しない)', () => {
    expect(norm(CSS), 'アプリ側のセルに text-align:start が無い').toMatch(
      /\.pkc-md-renderedtd,\.pkc-md-renderedth\{[^}]*text-align:start/,
    );
    expect(norm(VIEWER), '書き出し側のセルが start でない').toContain('text-align:start}');
    expect(norm(VIEWER), '書き出し側のセルが left のまま').not.toContain(
      'padding:4px8px;text-align:left}',
    );
    for (const sel of ['.pkc-fig-figure>figcaption', '.pkc-fig-table>figcaption']) {
      expect(norm(CSS), `アプリ側に ${sel} が無い`).toContain(sel);
      expect(norm(VIEWER), `書き出し側に ${sel} が無い`).toContain(sel);
    }
  });

  it('⚠ physical(right / left)は logical と同居していない(物理強制が反転しない)', () => {
    // ⚠ 直す前は `[data-pkc-align='end'], [data-pkc-align='right'] { text-align: end }`
    //    と**同居**していて、`direction: rtl` で物理右が左へ寄った
    expect(norm(CSS), 'physical と logical が同居している').toContain(
      '[data-pkc-align=right]{text-align:right',
    );
    expect(norm(VIEWER), 'physical と logical が同居している').toContain(
      '[data-pkc-align=right]{text-align:right}',
    );
  });
});

/**
 * 🔴 **透明な画像の後ろの格子**(依頼 138)。読む画面・別ウィンドウ・Split プレビューは同じ app.css の
 * `.pkc-md-rendered` 規則を使い、書き出し HTML には焼かれる ── どちらにも在ることと、
 * 実際に出る画像の class(`pkc-asset-ref`)に当たる選択子であることを見る。
 */
describe('透明な画像の後ろの格子(依頼 138)', () => {
  const norm = (x: string): string => x.replace(/['"]/g, '').replace(/\s+/g, '').replace(/;\}/g, '}');
  const VIEWER = shippedStyle().replace(/\/\*[\s\S]*?\*\//g, '');
  const RULE = '.pkc-md-renderedimg.pkc-asset-ref[src]';

  it('🔴 画像が実際に出す class が、格子の選択子に当たる', () => {
    const host = document.createElement('div');
    host.innerHTML = renderMarkdown('![図](asset:k1)\n');
    const img = host.querySelector('img')!;
    expect(img.classList.contains('pkc-asset-ref'), '画像の class が変わった').toBe(true);
    // 読み込んだ後(src が入った後)に当たり、読み込み前には当たらない(否定ケース)
    img.setAttribute('src', 'blob:x');
    expect(img.matches('img.pkc-asset-ref[src]')).toBe(true);
    img.removeAttribute('src');
    expect(img.matches('img.pkc-asset-ref[src]')).toBe(false);
  });

  it('🔴 アプリと書き出し HTML の両方に、格子の規則が在る', () => {
    for (const [name, css] of [['アプリ', CSS], ['書き出し', VIEWER]] as const) {
      const n = norm(css);
      expect(n, `${name}に格子の選択子が無い`).toContain(RULE);
      expect(n, `${name}に市松の描画が無い`).toMatch(/\.pkc-md-renderedimg\.pkc-asset-ref\[src\][^{]*\{[^}]*conic-gradient\(/);
    }
  });
});
