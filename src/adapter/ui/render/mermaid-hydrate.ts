/**
 * 描いた markdown の中の mermaid の器を、**PNG の `<img>` 1 枚**で埋める(P8 段③)。
 *
 * `markdown-render.ts` は fence を
 * `<div class="pkc-mermaid-placeholder" data-pkc-mermaid-src="...">` に変換する
 * ところまでやっており、**それを埋める側が PKC3 に存在しなかった**
 * (コメントだけが「adapter 層の hydrateMermaidPlaceholders が描く」と言っていた)。
 *
 * 方針(user 指示 2026-08-03):
 * - **描くのは見えたとき**(`IntersectionObserver`)── 20 枚あっても画面の分だけ
 * - **追従が悪ければ先読み**する ── 空き時間(`requestIdleCallback`)に同じ文書の
 *   残りを 1 枚ずつ。⚠ **入力が来たら止める**(先読みで打鍵が重くなったら本末転倒)
 * - **同じ図は焼き直さない** ── 鍵(原文 + テーマ + 幅 + dpr)が一致すれば IDB から
 * - **ObjectURL は要素の寿命終端で revoke**(2026-07-27 の不可侵指示)
 */
import { fenceSizeFromAttrs, type FenceSize } from '@features/markdown/fence-size';
import {
  cacheKey,
  DeviceRenderError,
  DiagramTooLargeError,
  renderToPng,
  readPalette,
  type Raster,
  type RasterKey,
} from './mermaid-raster';
import { errorMessageJa } from '@features/error-text';
import { ACTION_ICONS, iconSpan } from './icons';
import { markViewBig } from './view-big';
import { watchDevicePixelRatio } from './dpr-watch';
import { watchVisible } from './visible-watch';
import { readPngSize, reserveImageBox } from './png-size';
import { typingQuietIn } from './typing-gate';
import { PRINT_PALETTE, PRINT_THEME, printLightActive, setPrintLight } from './diagram-print';

/** 1 つの器を埋めるのに要る情報。 */
interface Pending {
  host: HTMLElement;
  source: string;
}

/**
 * 先読みで、空き時間 1 回に始める図の枚数(#1467)。
 * ⚠ 1 枚ずつだと、差し替えのたびに文書全体の配置と描画が走り(20,000 行で 1 回 約 180ms)、
 *   400 図で 100 秒ほど画面が重い。差し替えは 1 コマにまとめるので、まとめて始めるほど回数が減る。
 */
const PREFETCH_BATCH = 8;

/**
 * 配色が変わったら教える口(P8 段⑬)。
 *
 * 🔴 **観測器は全体で 1 つ**。`hydrateMermaid` は差分反映のたびに呼ばれる
 * (塊の数だけ)ので、呼ぶたびに `MutationObserver` を作ると観測器が積もる ──
 * 段⑪ で `IntersectionObserver` を 121 個作っていたのと同じ失敗になる。
 */
const themeWatchers = new Set<() => void>();
let themeObserver: MutationObserver | null = null;

function watchTheme(cb: () => void): () => void {
  themeWatchers.add(cb);
  if (themeObserver === null && typeof MutationObserver === 'function') {
    themeObserver = new MutationObserver(() => {
      for (const w of [...themeWatchers]) w();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-pkc-theme'],
    });
  }
  return () => {
    themeWatchers.delete(cb);
    // ⚠ 誰も見ていないなら止める(表示を畳んだ後も回り続けない)
    if (themeWatchers.size === 0) {
      themeObserver?.disconnect();
      themeObserver = null;
    }
  };
}

/**
 * 図を保存する導線(P8 段⑦)。
 *
 * > user 指示 2026-08-03「**mermaid 図のエクスポートをさせるとき以外は PNG ラスタを
 * > キャッシュして…**」── つまり**書き出しの導線が在る**前提の指示だったが、
 * > `renderToSvg()` は書かれたまま**呼び出し元が 0 件**だった(死んだコード)。
 *
 * ⚠ 器の中に置く ── 原文(`data-pkc-mermaid-src`)は器が持っているので、
 * binder は `closest` 1 回で「どの図か」に届く(押した所に原文を焼き込まない:
 * 大きい図の原文を属性で二重に持つことになる)。
 * ⚠ 図案だけのボタンにしない(段④ の規約)。地は無彩色・普段は控えめで、
 * hover / focus で立つ ── 「同じものが常に同じ場所にある」ので消しはしない。
 */
function saveButton(): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('data-pkc-action', 'export-diagram');
  btn.setAttribute('data-pkc-field', 'diagram-save');
  // ⚠ 図案は `icons.ts` から取る(手組みの絵文字を持たない ── P9 段③)
  const icon = iconSpan(ACTION_ICONS['save-diagram'] ?? 'arrow-down');
  const label = document.createElement('span');
  label.setAttribute('data-pkc-field', 'label');
  label.textContent = '図を保存';
  btn.append(icon, label);
  return btn;
}

function themeOf(): string {
  return document.documentElement.getAttribute('data-pkc-theme') ?? 'light';
}

/**
 * 🔴 **いま描くときの配色**(鍵に入る名前と色)。⚠ 読み口はここ 1 か所 ── 描くとき(`paintOnce`)と焼き直しの要否
 * (`recheck`)が別々に読むと、刷っている間だけ片方がずれて**焼き直しが終わらない**(#1163 依頼 232)。
 * 刷るために明るい配色へ差し替えている間(`diagram-print.ts`)は、画面の配色ではなく紙の配色を返す。
 */
function lookOf(): { theme: string; palette: ReturnType<typeof readPalette> } {
  return printLightActive()
    ? { theme: PRINT_THEME, palette: PRINT_PALETTE }
    : { theme: themeOf(), palette: readPalette() };
}

/**
 * 🔴 **刷る間だけ、図を明るい配色で描き直す**(#1163 依頼 232 / 349)。
 *
 * 描き直しが終わるまで待つ。返り値を呼ぶと画面の配色へ戻す(戻した絵は鍵が同じなので IDB のキャッシュから出る)。
 * ⚠ 画面全体のテーマは変えない(`<html data-pkc-theme>` に触らない ── 刷っている間、画面が明るく点滅する)。
 * ⚠ 見えていない器も描く(`hydrateAllNow` と同じ。紙は画面の外も刷る)。
 */
export async function renderDiagramsLightForPrint(root: ParentNode): Promise<() => void> {
  setPrintLight(true);
  // ⚠ 焼いた器の焼き直しは、配色の変化を聞く口(`recheck`)に任せる ── 条件の判定は鍵の 1 本のまま
  for (const w of [...themeWatchers]) w();
  let restored = false;
  const restore = (): void => {
    if (restored) return;
    restored = true;
    setPrintLight(false);
    for (const w of [...themeWatchers]) w();
  };
  try {
    await hydrateAllNow(root);
  } catch (e) {
    // ⚠ 投げたまま抜けると、明るい配色が立ったまま残る(以後の図が全部明るく焼かれる)
    restore();
    throw e;
  }
  return restore;
}

/**
 * 焼くときの**使える幅**(CSS px)。幅は 16px 刻みに丸める
 * ── 端数で鍵が散ると毎回焼き直しになる。
 *
 * 🔴 **器ではなく親を測る**(P8 段⑱ の変異試験で判明)。器
 * (`[data-pkc-mermaid-src]`)は段⑱ で `display: table` にした ── 中身に合わせて
 * 縮むので、**画像を入れる前の器の幅は `min-width` そのもの**(112px)である。
 * そこを測ると、どんなに大きな図でも常に 160px で焼くことになり、
 * 大きい図が潰れて読めなくなる。使える幅を知っているのは**親**の側。
 */
function widthOf(host: HTMLElement): number {
  const w = host.parentElement?.clientWidth || host.clientWidth || 640;
  return Math.max(160, Math.round(w / 16) * 16);
}

/**
 * `root` の中の mermaid の器を埋める。
 *
 * @returns この塊の面倒を見る口。⚠ **必ず `dispose()` する** ── 呼ばないと
 *   焼いた PNG の URL が生き残る。
 *   ⚠ 差分反映で器が差し替わる面では、新しい塊を作る前に `prune()` を呼ぶ
 *   ── 返り値が 0 なら、その塊はもう畳んでよい。
 */
export interface MermaidScope {
  /** 全部畳む(URL の revoke と観測の解除)。 */
  dispose(): void;
  /**
   * DOM から外れた器のぶんだけ畳んで、**まだ画面に居る器の数**を返す。
   *
   * 🔴 これが無いと、編集プレビューのように**器を差し替えながら何度も呼ぶ**面で
   * 塊が積もる(P8 段⑰。レビュー H-5)── 実測: 器を差し替えて 5 回呼ぶと
   * `createObjectURL` 5 回 / `revokeObjectURL` 0 回で、画面に無い PNG の URL が
   * 4 本生きたままだった。
   */
  prune(): number;
  /**
   * `root` の中の、まだ描けていない器を**いますぐ**描いて、終わるまで待つ(#1087)。
   * 失敗も「終わり」に数える。⚠ 観測や先読みを待たない(印刷は画面の外の図も刷る)。
   */
  flush?(root: ParentNode): Promise<void>;
}

/**
 * 生きている塊。⚠ `hydrateAllNow` が**描いた本人**に頼むための名簿 ──
 * 別の塊を作って描くと、同じ器を 2 度焼き、片方の ObjectURL が寿命終端まで残る。
 */
const liveScopes = new Set<MermaidScope>();

/**
 * 🔴 **塊を「印刷が頼む名簿」へ載せる**(#528 ②)。PNG に焼かない種類(React の枠)も、印刷では画面の外の物まで
 * 作らせる必要があるので、`flush` を持つ塊はここへ載せる。⚠ `dispose` で名簿から外す(外さないと畳んだ塊を頼み続ける)。
 */
export function registerLiveScope(scope: MermaidScope): MermaidScope {
  liveScopes.add(scope);
  const dispose = scope.dispose.bind(scope);
  scope.dispose = () => {
    liveScopes.delete(scope);
    dispose();
  };
  return scope;
}

/**
 * `root` の中の図(mermaid / chart)を、見えているかに関わらず全部描いて待つ(#1087 ── 印刷用)。
 * ⚠ 描くのは各塊が持つ既存の道(キャッシュ鍵・直列の焼き・差し替え)をそのまま使う。
 */
export async function hydrateAllNow(root: ParentNode): Promise<void> {
  await Promise.all([...liveScopes].map((s) => s.flush?.(root)));
}

/**
 * 🔴 **図の種類ごとの違いはここだけ**(#188 で chart が加わったときに確立)。
 *
 * 見えたら描く / 先読み / 配色・幅・dpr で焼き直す / ObjectURL を寿命終端で捨てる ──
 * これらは**種類に依らない**。⚠ chart 用に hydrate をもう 1 本書くと、
 * 上の 4 つの規律が 2 か所に散り、**片方だけ直す**未来が確定する(§7)。
 */
export interface DiagramKind {
  /** 器を見つける属性(原文もここに入っている)。 */
  attr: string;
  /** 状態属性の前置き(`data-pkc-<name>-state`)。 */
  name: string;
  /** `<img>` の `data-pkc-field`。 */
  imgField: string;
  /** 読み上げ用の文。⚠ 原文から作る(絵しか無い面では唯一の情報)。 */
  alt(source: string): string;
  /** 焼く。⚠ 貯める所は共通(`renderCachedPng`)。 */
  render(key: RasterKey): Promise<Raster>;
  /** 描けたが取りこぼしがあるとき、絵の上に出す 1 行(`data-pkc-<name>-note`)。無ければ `null` / 未指定。 */
  note?(source: string): string | null;
  /** 「図を保存」を出すか(SVG で書き出せる種類だけ)。 */
  savable: boolean;
  /**
   * 🔴 **焼く大きさを決める**(v4.2 PR-1)── 原文の明示と器の縦横の固定(`data-pkc-fixed-width` / `-height`)から。
   * 省略 = 器の幅のまま(mermaid / plotly ── 今までどおり)。
   * @param base 器の幅から決めた既定の幅(CSS px)
   */
  rasterSize?(source: string, fence: FenceSize, base: number): { width: number; height?: number };
  /**
   * 絵を押すと別窓で大きく見る印(`markViewBig`)を付けるか。既定は付ける。
   * `false` = 器そのものが別の押し所(板の PDF は器が「元のノートを開く」ボタン)── 絵が奪うと二重になる。
   */
  viewBig?: boolean;
}

export const MERMAID_KIND: DiagramKind = {
  attr: 'data-pkc-mermaid-src',
  name: 'mermaid',
  imgField: 'mermaid-image',
  alt: () => '図',
  render: (key) => renderToPng(key),
  savable: true,
};

/**
 * 器が全部 DOM から外れた塊を畳む(P8 段⑰)。
 * ⚠ **その場で配列を縮める** ── 畳んだ塊を残すと、次の tick でまた数えることになる。
 * 🔑 板の中の図(`place-embed.ts`、#529 W3-②)も同じ 1 本を使う ── 面ごとに写すと、
 *   片方だけ直した日に塊が積もる(§7)。
 */
export function pruneScopes(scopes: MermaidScope[]): void {
  for (let i = scopes.length - 1; i >= 0; i--) {
    if (scopes[i]!.prune() === 0) {
      scopes[i]!.dispose();
      scopes.splice(i, 1);
    }
  }
}

/** 器を埋めるときの付帯の指定。 */
export interface HydrateOptions {
  /**
   * 🔴 編集プレビューの図(途中の原文)。立てると焼いた絵を**最古扱いで**キャッシュへ置く
   * (`RasterKey.volatile`)── 静穏 tick ごとに増える途中の絵が、他のノートの図を LRU で押し出さない。
   */
  readonly volatile?: boolean;
}

export function hydrateMermaid(
  root: ParentNode | readonly ParentNode[],
  opts?: HydrateOptions,
): MermaidScope {
  return hydrateDiagrams(root, MERMAID_KIND, opts);
}

export function hydrateDiagrams(
  root: ParentNode | readonly ParentNode[],
  kind: DiagramKind,
  opts: HydrateOptions = {},
): MermaidScope {
  // ⚠ **複数の根をまとめて受ける**(P8 段⑪)── 差分反映は「新しく入った要素」を
  // 何個も渡してくるので、1 個ずつ呼ぶと **要素の数だけ観測器ができる**
  // (121 個の IntersectionObserver、121 個の idle ループ)。
  // ⚠ 根そのものが器である場合も拾う(`querySelectorAll` は自分を含まない)
  const roots: readonly ParentNode[] = Array.isArray(root)
    ? (root as readonly ParentNode[])
    : [root as ParentNode];
  const hosts: HTMLElement[] = [];
  for (const r of roots) {
    if (r instanceof Element && r.matches(`[${kind.attr}]`)) hosts.push(r as HTMLElement);
    hosts.push(...r.querySelectorAll<HTMLElement>(`[${kind.attr}]`));
  }
  if (hosts.length === 0) return { dispose: () => undefined, prune: () => 0, flush: () => Promise.resolve() };

  /** 器 → いま貸している ObjectURL。**焼き直したら前のを返す**。 */
  const urlOf = new Map<HTMLElement, string>();
  let disposed = false;
  let idle = 0;
  /** 打鍵が止まるのを待つ timer(0 = 待っていない)。 */
  let quietTimer = 0;
  const queue: Pending[] = [];
  const done = new WeakSet<HTMLElement>();
  /** 焼き**始めた**器(配色を変えたときの対象。`urlOf` は焼き終わったものだけ)。 */
  const started = new Set<HTMLElement>();
  /** 器 → **その絵を焼いたときの鍵**(段㉘。焼き直しの要否はこれで決める)。 */
  const bakedKey = new Map<HTMLElement, string>();
  /** 器 → **いま焼いている最中の絵の鍵**(進行中に同条件で再焼きするのを防ぐ)。 */
  const inFlightKey = new Map<HTMLElement, string>();
  /** 非表示中に条件が変わり、可視化時に焼き直しを保留した器(#1480)。 */
  const deferred = new Set<HTMLElement>();

  /**
   * 焼き直しの世代(P8 段⑰。レビュー H-8 / M)。
   * 🔴 配色を続けて変えると、**最後に解決した**古い配色の絵が残る ── 焼くのは
   * 非同期なので、後から始まった方が先に終わりうる。世代が古い結果は捨てる。
   * 🔴 **世代は器ごとに持つ**(#1467 のレビューで判明)。全体で 1 つにしていた頃は、
   *   器 A だけ焼き直すときにも世代を上げたので、**別の幅の器 B が正しい条件で焼いている最中の結果まで捨てていた** ──
   *   B は「いま焼いている」控えが消え、`done` にも入っているので、次の引き金(配色・幅・dpr の変化)まで原文のまま残る。
   */
  // ⚠ WeakMap ── 外れた器の控えを抱えない(`prune` で消すと、付け直された器の世代が 0 へ戻って古い結果が通る)
  const genOf = new WeakMap<HTMLElement, number>();
  const genAt = (host: HTMLElement): number => genOf.get(host) ?? 0;

  /**
   * 🔴 **差し替えは溜めて、次のコマで 1 回にまとめて当てる**(#1467)。
   * ⚠ 図 1 枚ごとに `<img>` を差し込むと、そのたびに**文書全体の配置**がやり直しになる ──
   *   20,000 行・図 400 枚のノートで 1 回約 180 ms、開いてから約 100 秒、スクロールが最大 0.4 秒引っかかっていた
   *   (trace。JS は 1 枚 2 ms 未満で、重いのは配置と描画)。まとめれば、配置は「まとめた回数」で済む。
   * ⚠ 溜めている間に条件が変わりうるので、載せてよいかの判定は**当てる瞬間**に行う(下の `commit` の中)。
   */
  const pendingCommits: (() => void)[] = [];
  /** 予約した当て時の取り消し(`null` = 予約なし)。 */
  let cancelCommit: (() => void) | null = null;
  const flushCommits = (): void => {
    cancelCommit = null;
    const jobs = pendingCommits.splice(0);
    for (const job of jobs) job();
  };
  /**
   * 次のコマに当てる。⚠ 背景のタブでは requestAnimationFrame が止まる ── 待つと先読みも止まるので、
   * 見えていない間はコマを待たずに当てる(見えていないので、配置をやり直しても画面は引っかからない)。
   */
  const scheduleCommit = (): (() => void) => {
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (!hidden && typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(flushCommits);
      return () => cancelAnimationFrame(id);
    }
    const id = setTimeout(flushCommits, 0);
    return () => clearTimeout(id);
  };
  /**
   * 差し替えを溜める。当て終わったら解決する(呼び手が「載った後」を待てるように)。
   * ⚠ 1 枚の失敗は**その呼び手へ返す**(投げたまま抜けると、同じコマに溜めた残りが載らない)。
   */
  const commit = (job: () => void): Promise<void> =>
    new Promise((resolve, reject) => {
      pendingCommits.push(() => {
        try {
          job();
          resolve();
        } catch (e) {
          reject(e);
        }
      });
      if (cancelCommit === null) cancelCommit = scheduleCommit();
    });

  /** 焼いている最中の器 → その完了(`flush` が待つ。同じ器を 2 度焼かない)。 */
  const running = new Map<HTMLElement, Promise<void>>();
  const paint = (p: Pending, force = false): Promise<void> => {
    const run = paintOnce(p, force);
    running.set(p.host, run);
    void run.finally(() => {
      if (running.get(p.host) === run) running.delete(p.host);
    });
    return run;
  };
  /**
   * 🔴 **焼く条件(鍵)を作る 1 か所**。焼く側(`paintOnce`)と焼き直しの要否を決める側(`recheck`)が
   *   **同じ関数**を呼ぶ ── 直す前は `recheck` が「器の幅だけ」で鍵を作り直していたので、
   *   縦横を固定した図(`width=` / `height=`、グラフの JSON の `"width"` / `"height"` も)は鍵が**永久に一致せず**、
   *   幅・dpr・テーマ・原文のどれも変わっていない通知(高さの変化で鳴る `ResizeObserver` 等)のたびに焼き直していた。
   */
  const keyFor = (host: HTMLElement, source: string, look: ReturnType<typeof lookOf>, dpr: number): RasterKey => {
    const base = widthOf(host);
    // 🔑 縦横の固定(v4.2 PR-1)── 種類が口を持つときだけ(無ければ器の幅のまま)
    const sized =
      kind.rasterSize?.(source, fenceSizeFromAttrs((name) => host.getAttribute(name)), base) ?? { width: base };
    return {
      source,
      theme: look.theme,
      palette: look.palette,
      width: sized.width,
      ...(sized.height === undefined ? {} : { height: sized.height }),
      dpr,
      ...(opts.volatile === true ? { volatile: true } : {}),
    };
  };
  const paintOnce = async (p: Pending, force: boolean): Promise<void> => {
    if (disposed) return;
    // ⚠ **画面から外れた器には描かない**(差し替え済みの器を先読み列が
    //    焼き続けていた ── 配色経路 と規則を 1 つに寄せる)
    if (!p.host.isConnected) return;
    // ⚠ 非表示中は描かない ── 先読み等で 640px 代用幅で誤って焼くのを防ぐ(#1473 / #1480)。
    if (typeof p.host.checkVisibility === 'function' && !p.host.checkVisibility()) return;
    if (!force && done.has(p.host)) return;
    done.add(p.host);
    started.add(p.host);
    const at = genAt(p.host);
    let currentKey = '';
    try {
      const key = keyFor(p.host, p.source, lookOf(), window.devicePixelRatio || 1);
      currentKey = cacheKey(key);
      inFlightKey.set(p.host, currentKey);
      // 🔑 **焼いている最中の印**(#1467)── 読み上げに「この場所はいま書き換わる」と伝える標準の属性。
      //    ⚠ 「いつ焼き始めたか」を外から見られる唯一の点でもある ── smoke はこれで
      //    「打っている間に画面の外の図を焼き**始めた**か」を判定する(焼き上がった時刻では、
      //    打つ前に始めた物と打っている間に始めた物の区別がつかない)
      p.host.setAttribute('data-pkc-probe-path', (globalThis as { __probeTag?: string }).__probeTag ?? '?');
      p.host.setAttribute('aria-busy', 'true');
      const raster = await kind.render(key);
      if (disposed) return;
      // 🔴 **差し替える前に絵の大きさを読む**(#1467)── 読み込み前の `<img>` は高さが決まらず、
      //    差し替えた瞬間に器が縮んで下の物が上へずれる。ずれた先で「見えた」図が、打っている間に焼き始めていた
      const natural = await readPngSize(raster.png);
      if (disposed) return;
      await commit(() => {
        // ⚠ 焼いている間(と、溜めている間)に配色が変わった / 器が外れたなら**載せない**
        //    (載せると古い配色の絵が最後に勝つ)
        if (disposed || at !== genAt(p.host) || !p.host.isConnected) return;
        const url = URL.createObjectURL(raster.png);
        const img = document.createElement('img');
        img.setAttribute('data-pkc-field', kind.imgField);
        // ⚠ **絵しか無い面で唯一の情報**。種類ごとに中身を書く(#188 の chart は数値の要約)
        img.alt = kind.alt(p.source);
        img.decoding = 'async';
        img.src = url;
        // ⚠ 焼いた実寸ではなく**CSS 幅**で出す(dpr 倍で焼いているので縮む = 鮮明)。
        // 🔴 器いっぱいに引き伸ばさない(P8 段⑱)── 2 節点の図が 875×1286px を
        //    占めていた。`cssWidth` は SVG の自然幅で頭打ちにした値
        img.style.width = `${raster.cssWidth}px`;
        img.style.maxWidth = '100%';
        img.style.height = 'auto';
        // 🔑 読み込み前でも場所が決まるよう、縦横を持たせる(見た目の大きさは上の `style` のまま)
        reserveImageBox(img, raster.cssWidth, natural);
        /**
         * 🔴 **押すと別窓で実寸で見られる**(#527 案 A。user 指示 2026-08-28
         * 「**別ウィンドウで実寸で開いて拡大縮小できるようにしてほしい**」)。
         *
         * ⚠ **ボタンを置かない** ── 図は本文に何枚でも入るので、置くと
         *   **図の数だけ常設の物が増える**(#501「増えすぎたボタンを整理する」と逆向き)。
         * 🔑 絵そのものを押し所にする ── 画像を押すと大きくなるのは広く通じた動きで、
         *   カーソル(`zoom-in`)と吹き出しで**押せることをその場で示す**。
         * ⚠ **段組みのときこそ効く** ── 段に収めるために縮めてあるので
         *   (`app.css` の `--pkc-col-h` の頭打ち)、実寸で見る道が要る。
         *
         * 🔴 **編集の面(1 面)では付けない**(2026-08-28、実ブラウザで測って判明)。
         *   ⚠ あちらは**図を押すとその原文が開く**(`RowSwap`)のが動線である。
         *   付けたまま測ったら、**窓が開いて行は開かなかった**
         *   ── つまり**図の原文を直す道を丸ごと奪っていた**。
         *   🔑 判定は `markViewBig` **1 か所**が持つ(2026-08-28 に本文の画像へ
         *   広げたとき、ここに直書きすると同じ判定が 2 か所になった ── §7)。
         */
        p.host.textContent = '';
        p.host.append(img);
        // ⚠ **繋いでから**印を付ける(`markViewBig` は面を `closest` で読むので、
        //    繋ぐ前だと「どの面か」が分からない)
        if (kind.viewBig !== false) markViewBig(img);
        // ⚠ SVG で書き出せる種類だけ「保存」を出す(押せない導線を置かない)
        if (kind.savable) p.host.append(saveButton());
        p.host.setAttribute(`data-pkc-${kind.name}-state`, 'ready');
        // 取りこぼし(上限で切った / 読めない系列を飛ばした)は絵の上に 1 行で知らせる
        const note = kind.note?.(p.source) ?? null;
        if (note === null) p.host.removeAttribute(`data-pkc-${kind.name}-note`);
        else p.host.setAttribute(`data-pkc-${kind.name}-note`, note);
        // ⚠ **差し替えてから**前の URL を捨てる(生成物の寿命終端 ── 不可侵指示)
        const prev = urlOf.get(p.host);
        urlOf.set(p.host, url);
        if (prev !== undefined) URL.revokeObjectURL(prev);
        // 🔑 **どの条件で焼いたか**を控える(段㉘)── 焼き直すかどうかは
        //    これと「いまの条件」を比べて決める。⚠ 控えるのは `cacheKey` そのもの
        //    にする ── 別に条件を書き起こすと、鍵に項目が増えたときにここだけ
        //    古くなる(段⑬ の「鍵はあるが焼き直す者がいない」の再演になる)
        bakedKey.set(p.host, currentKey);
      });
    } catch (e) {
      // ⚠ 失敗しても**原文は残す**(器の中の `<pre>` を消すのは成功したときだけ)
      p.host.setAttribute(`data-pkc-${kind.name}-state`, 'failed');
      // ⚠ 例外の前置き「Error:」を画面に出さない / 切るときは「…」で切ったと分かるようにする(#1087)
      // 🔴 裏の処理が起動できなかった等の英語(`chart: load failed`)は、画面に出る手前で日本語にする
      //    (日本語の理由・書き方の間違いの理由は表に当たらず、そのまま通る)
      const why = errorMessageJa(e instanceof Error ? e.message : String(e));
      // 🔴 端末の都合で描けなかったときは別の印を付ける(画面の字を「書き方を確かめて」にしない)
      if (e instanceof DeviceRenderError) p.host.setAttribute(`data-pkc-${kind.name}-device`, '');
      else p.host.removeAttribute(`data-pkc-${kind.name}-device`);
      // 🔴 大きすぎて描けなかったときも別の印(#1163 依頼 369)── 画面の字は理由(上限の数)そのもの
      if (e instanceof DiagramTooLargeError) p.host.setAttribute(`data-pkc-${kind.name}-too-large`, '');
      else p.host.removeAttribute(`data-pkc-${kind.name}-too-large`);
      p.host.setAttribute(`data-pkc-${kind.name}-error`, why.length > 120 ? `${why.slice(0, 119)}…` : why);
    } finally {
      if (inFlightKey.get(p.host) === currentKey) inFlightKey.delete(p.host);
      // ⚠ 同じ器を焼き直している最中(新しい鍵が飛んでいる)なら、印はその焼きに任せる
      if (!inFlightKey.has(p.host)) p.host.removeAttribute('aria-busy');
    }
  };

  // 🔑 見えたら描く(「見えたか」の判定は `visible-watch.ts` の 1 本 ── 本文に埋め込んだ
  //    SQL の答えも同じ口を使う。#1223)
  const io = watchVisible((host) => {
    const source = host.getAttribute(kind.attr) ?? '';
    // ⚠ 非表示中に条件が変わり、焼き直しを保留した器が見えたら最新条件で強制焼き直し(#1480)
    if (deferred.has(host)) {
      deferred.delete(host);
      (globalThis as { __probeTag?: string }).__probeTag = 'deferred';
      void paint({ host, source }, true);
      return;
    }
    (globalThis as { __probeTag?: string }).__probeTag = 'visible';
      void paint({ host, source });
  });

  /**
   * 🔑 **焼いた条件が変わった器を焼き直す**(P8 段⑬ で配色、段㉘ で幅と dpr)。
   *
   * 🔴 段⑬ で分かったこと ── 鍵にテーマが入っていても、**焼き直しを起こす者が
   * いなければ画面は前の色のまま**である(実測: ダークにしても `<img src>` が
   * 変わらず平均輝度 231.2 のまま)。段㉘ で、**同じ穴が幅と dpr に残っていた**
   * ことが実測で分かった:
   *
   * | | 器の幅 | PNG 実寸 | dpr |
   * |---|---|---|---|
   * | 初期 | 685px | 688 × 28 | 1 |
   * | 幅を広げた | 974px | **688 × 28**(そのまま) | 1 |
   * | dpr を 3 に | 974px | **688 × 28**(そのまま) | 3 |
   * | 塊を作り直した | 974px | 2928 × 122 | 3 |
   *
   * ── ズームすると**周りの文字だけ鮮明になって図はぼける**(3 倍の画面に
   * 1 倍の絵を出す)。ペイン幅を広げても図は小さいまま。
   *
   * 🔑 **条件は `cacheKey` そのもの**で判定する ── 「何が変わったら焼き直すか」を
   * 別に書き起こすと、鍵に項目が増えたときにここだけ古くなる。鍵と一致させておけば、
   * 鍵が増えた瞬間に引き金も追随する(この repo の規律:**判定を増やさない**)。
   *
   * ⚠ 焼き直すのは**すでに焼いた器だけ** ── まだ見えていない器は、見えたときに
   * 新しい条件で焼かれるので、ここで先回りすると遅延読みの意味が消える。
   */
  const recheck = (): void => {
    if (disposed) return;
    // ⚠ テーマと配色と dpr は**器によらない**ので 1 度だけ読む
    //    (`readPalette` は `getComputedStyle` なので、器ごとに呼ぶと高い)
    const look = lookOf();
    const dpr = window.devicePixelRatio || 1;
    // ⚠ **焼き始めた器**を対象にする ── 焼き終わったもの(`urlOf`)だけだと、
    //    ちょうど焼いている最中の 1 枚が古い条件のまま残る
    for (const host of started) {
      if (!host.isConnected) continue;
      const source = host.getAttribute(kind.attr) ?? '';
      const k = cacheKey(keyFor(host, source, look, dpr));
      if (bakedKey.get(host) === k || inFlightKey.get(host) === k) {
        deferred.delete(host);
        continue;
      }
      // ⚠ 非表示中は焼き直さない ── 隠れただけなのに 640px で焼いてしまい、
      //    戻ったときに本当の幅で 2 度焼きになる(#1473 / #1480)。
      //    見えたとき(IntersectionObserver)に最新の条件で焼き直せるよう、deferred に控えて観測を戻す。
      if (typeof host.checkVisibility === 'function' && !host.checkVisibility()) {
        deferred.add(host);
        io.observe(host);
        continue;
      }
      deferred.delete(host);
      // ⚠ **この器の**飛んでいる焼きの結果だけを捨てる(古い条件を最後に勝たせない)。
      //    ⚠ 他の器の世代は上げない ── 上げると、条件の合っている焼きまで捨てる(上の `genOf`)
      genOf.set(host, genAt(host) + 1);
      (globalThis as { __probeTag?: string }).__probeTag = 'recheck';
      void paint({ host, source }, true);
    }
  };

  /**
   * 引き金をまとめて受ける口(段㉘)。
   * ⚠ **間引く** ── ペインをドラッグで広げると `ResizeObserver` が毎フレーム
   * 鳴る。焼くのはメインスレッドなので、その全部で焼いたら掴んでいる間ずっと詰まる。
   * ⚠ 空振りの通知は `recheck` が鍵で弾く(幅は 16px 刻みに丸めてあるので、
   * 1px ずつの変化では鍵が動かない)。
   */
  let settle = 0;
  const schedule = (): void => {
    if (disposed) return;
    clearTimeout(settle);
    settle = setTimeout(recheck, 150) as unknown as number;
  };

  const unwatchTheme = watchTheme(recheck);

  /**
   * 🔑 **器の幅が変わったら**(段㉘)。⚠ 観るのは器ではなく**親** ──
   * 器は `display: table` で中身に合わせて縮むので、器を観ると
   * 「焼く → 器が広がる → また焼く」の輪になる。親なら中身に依らない。
   */
  const ro =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          schedule();
        })
      : null;
  if (ro) {
    const seen = new Set<Element>();
    for (const host of hosts) {
      const parent = host.parentElement;
      // ⚠ 親は器どうしで共有されるので、**重複して観測しない**
      if (parent && !seen.has(parent)) {
        seen.add(parent);
        ro.observe(parent);
      }
    }
  }

  /**
   * 🔑 **dpr が変わったら**(段㉘。ブラウザのズーム / 別の密度の画面へ移動)。
   * ⚠ 仕掛けの中身は `dpr-watch.ts` へ出した(#953。段組みの罫線にも同じ入力が
   *   要ると分かった ── 同じ判定を 2 か所に書かない、CLAUDE.md §7)。
   */
  const unwatchDpr = watchDevicePixelRatio(schedule);

  for (const host of hosts) {
    io.observe(host);
    queue.push({ host, source: host.getAttribute(kind.attr) ?? '' });
  }

  /**
   * 🔑 **先読み**(user 指示「スクロール追従が悪いなら…あらかじめ」)。
   * 空き時間に PREFETCH_BATCH 枚ずつ。⚠ 1 束ごとに空き時間を取り直す ── 束を続けて回すと
   * そのフレームで打鍵が詰まる。
   * ⚠ 2026-10 までは 1 枚ずつだった ── 差し替えのたびに長いノートの配置が丸ごとやり直しになり、
   *   その回数のほうが重かった(#1467。焼く処理は `kind.render` の側で 1 本ずつ直列)。
   */
  const ric: typeof requestIdleCallback | undefined =
    typeof requestIdleCallback === 'function' ? requestIdleCallback : undefined;
  const step = (): void => {
    idle = 0;
    if (disposed) return;
    // 🔴 **打っている間は新しく始めない**(#1467)。画面の外の図を焼いて載せるたびに文書全体の配置が
    //    やり直しになり、打鍵が遅れる。⚠ 始める側だけ止める(焼いている最中の物は終わらせる)。
    //    ⚠ 見えている図は `watchVisible` の経路で焼くので、ここでは止まらない。
    const wait = typingQuietIn();
    if (wait > 0) {
      quietTimer = setTimeout(() => {
        quietTimer = 0;
        if (!disposed) idle = ric ? ric(step, { timeout: 2000 }) : 0;
      }, wait) as unknown as number;
      return;
    }
    // 🔑 空き時間 1 回で **PREFETCH_BATCH 枚**を始める ── 差し替えは上の `commit` が 1 コマにまとめるので、
    //    1 枚ずつ始めると、まとめる相手がいない(#1467)。⚠ 焼く処理そのものは `kind.render` の側で直列
    const batch = queue.splice(0, PREFETCH_BATCH);
    if (batch.length === 0) return;
    (globalThis as { __probeTag?: string }).__probeTag = 'prefetch';
      void Promise.all(batch.map((p) => paint(p))).then(() => {
      if (!disposed && queue.length > 0) idle = ric ? ric(step, { timeout: 2000 }) : 0;
    });
  };
  if (ric) idle = ric(step, { timeout: 2000 });

  const scope: MermaidScope = {
    flush: async (flushRoot) => {
      const jobs: Promise<void>[] = [];
      for (const host of hosts) {
        if (disposed || !flushRoot.contains(host)) continue;
        const inFlight = running.get(host);
        if (inFlight) jobs.push(inFlight);
        else if (!done.has(host))
          (globalThis as { __probeTag?: string }).__probeTag = 'flush';
      jobs.push(paint({ host, source: host.getAttribute(kind.attr) ?? '' }));
      }
      await Promise.all(jobs);
    },
    dispose: () => {
      liveScopes.delete(scope);
      disposed = true;
      cancelCommit?.();
      flushCommits(); // ⚠ 待っている呼び手を解決させる(中身は disposed を見て何もしない)
      io.disconnect();
      unwatchTheme();
      // ⚠ 段㉘ で足した引き金も**全部畳む**(観測器と待ち時間を残さない)
      ro?.disconnect();
      clearTimeout(settle);
      unwatchDpr();
      clearTimeout(quietTimer);
      if (idle !== 0 && typeof cancelIdleCallback === 'function') cancelIdleCallback(idle);
      // ⚠ **表示の寿命終端で捨てる**(生成物を残さない)
      for (const u of urlOf.values()) URL.revokeObjectURL(u);
      urlOf.clear();
      started.clear();
      bakedKey.clear();
      inFlightKey.clear();
      deferred.clear();
    },
    prune: () => {
      if (disposed) return 0;
      // ⚠ 外れた器のぶんだけ返す(生きている `<img>` は壊さない)
      for (const [host, url] of [...urlOf]) {
        if (host.isConnected) continue;
        URL.revokeObjectURL(url);
        urlOf.delete(host);
        started.delete(host);
        bakedKey.delete(host);
        inFlightKey.delete(host);
        deferred.delete(host);
        io.unobserve(host);
      }
      let live = 0;
      for (const h of hosts) if (h.isConnected) live += 1;
      return live;
    },
  };
  liveScopes.add(scope);
  return scope;
}
