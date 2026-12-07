/**
 * 🔴 **データフロー図のボタンとパネル**(v4.3 Phase 3 / #2130)。
 *
 * データセットか SQL ビューが 1 つ以上あるノートの読む面にだけ、本文の上に「データフロー図」ボタンを出す。
 * 押すと、本文の上に畳めるパネルで依存図(`features/dataflow/lineage.ts` の SVG)を開く。ノードを押す
 * (またはフォーカスして Enter / Space)と、本文の該当ブロックへ移動して一瞬だけ強調する。
 *
 * ## 定常コスト 0
 *
 * - 本文にデータフローの印が無ければ(`mayHaveDataflow`)、評価器も DAG も作らず、置き場を空にして終わる。
 * - 印が在っても、データセットもビューも無ければ何も出さない。
 * - 配置の計算と SVG はパネルを**開いたときだけ**作る(ボタンを出すだけなら DAG の件数を数えるだけ)。
 *
 * ## 評価との連携
 *
 * 図を開いても SQLite / DuckDB は**起動しない**。本文の下見・グラフ・ツールが既に評価した答え
 * (`DataflowEngine.settledStatus`)だけを札に反映し、開いている間に評価が終わったら描き直す。
 *
 * ## 印刷・画像化
 *
 * 置き場は本文の器(`detail-body`)の**外**に置くので、PNG の画像化(本文の器を写す)には入らない。
 * 印刷は `app.css` の `@media print` が置き場ごと隠す。
 */
import {
  buildDataflowLineage,
  layoutDataflowLineage,
  mayHaveDataflow,
  renderDataflowLineageSvg,
  type DataflowLineage,
} from '@features/dataflow/lineage';
import {
  DUCKDB_FORECAST_NOTE,
  DUCKDB_FORECAST_REASON_TEXT,
  forecastDuckDbViews,
} from '@features/dataflow/engine-select';
import { frontmatterLineCount } from '@features/markdown/frontmatter';
import { revealBlock } from './heading-fold';
import { scrollSettled } from './long-note';
import type { DataflowEngine } from './dataflow-engine';
import { knownAssetByteSize } from '@adapter/platform/storage/asset-byte-sizes';

/** 置き場の印(本文の器の外。印刷で隠す)。 */
export const LINEAGE_SLOT_ATTR = 'data-pkc-lineage-slot';
/** 本文のブロックを一瞬強調する印。 */
export const LINEAGE_FLASH_ATTR = 'data-pkc-lineage-flash';
/** 強調を外すまでの時間(ms)。 */
export const LINEAGE_FLASH_MS = 1600;

/**
 * 🔴 **原文の行 → 本文の該当ブロック**。描画は `data-pkc-source-line`(前付けを剥がした後の行番号)を焼くので、
 * 前付けの行数を引いて探す。ちょうどの行が無ければ、その行を含む(始まりが手前で終わりが後ろの)いちばん内側の塊。
 */
export function findBlockForLine(host: ParentNode, body: string, line: number): HTMLElement | null {
  const target = line - frontmatterLineCount(body);
  let best: HTMLElement | null = null;
  let bestStart = -1;
  for (const el of host.querySelectorAll<HTMLElement>('[data-pkc-source-line]')) {
    const start = Number(el.getAttribute('data-pkc-source-line'));
    if (!Number.isFinite(start)) continue;
    if (start === target) return el;
    const endRaw = el.getAttribute('data-pkc-source-end');
    const end = endRaw === null ? start : Number(endRaw);
    // ⚠ 同じ始まりなら後に出た方(内側)を採る
    if (start <= target && end >= target && start >= bestStart) {
      best = el;
      bestStart = start;
    }
  }
  return best;
}

function prefersReducedMotion(view: Window | null): boolean {
  try {
    return view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

/**
 * 🔴 **本文の塊へ移動して一瞬強調する**。見つからなければ `false`。
 *
 * 🔑 飛び方は目次(`tocJump`)と同じ道筋にそろえる(#2138 ⑥):① 覆っている畳みを開く(畳んだ章の中の塊は
 *   `display:none` で、`scrollIntoView` が無言の no-op になる)② 送る ③ 長大なノートは描かれて実寸になった後に
 *   1 度だけ合わせ直し、画像(グラフの PNG)の読み込みで押し流されたら送り直す(`scrollSettled`)。段組みでは横も中央へ。
 * ⚠ 送った後の図の描き直し(評価が終わった札の反映)は焦点を戻すときに `preventScroll` を付ける
 *   ── 付けないと、滑らかに送っている最中に**図の位置へ引き戻される**(印刷レイアウト表示・長いノートで踏んだ)。
 */
export function jumpToBlock(host: HTMLElement, body: string, line: number): boolean {
  const el = findBlockForLine(host, body, line);
  if (el === null) return false;
  const view = host.ownerDocument.defaultView;
  revealBlock(host, el);
  const smooth = !prefersReducedMotion(view);
  // 🔴 段組み(横送り)では横も中央へ ── 縦だけ合わせると段の端に半分隠れる
  const columns = el.closest('[data-pkc-columns-on]') !== null;
  scrollSettled(host, el, (first) => {
    try {
      el.scrollIntoView({
        behavior: first && smooth ? 'smooth' : 'auto',
        block: 'center',
        ...(columns ? { inline: 'center' as const } : {}),
      });
    } catch {
      el.scrollIntoView();
    }
  });
  el.setAttribute(LINEAGE_FLASH_ATTR, '');
  const timer = view?.setTimeout ?? setTimeout;
  timer(() => el.removeAttribute(LINEAGE_FLASH_ATTR), LINEAGE_FLASH_MS);
  return true;
}

let controlSeq = 0;

/**
 * 描き直した SVG で、同じノードへ焦点を戻す。
 * 🔴 `preventScroll` 必須(#2138 ⑥)── 描き直しはノードを押して本文へ送っている最中にも来る(評価が終わった札の反映)。
 *   付けないと焦点の移動が**送りを打ち消して図の位置へ引き戻す**。
 */
export function focusNode(scroll: HTMLElement, id: string): void {
  for (const g of scroll.querySelectorAll<SVGGElement>('[data-pkc-lineage-node]')) {
    if (g.getAttribute('data-pkc-lineage-node') === id) {
      g.focus({ preventScroll: true });
      return;
    }
  }
}

/**
 * 🔴 **1 つの面(主の枠 / 留めた枠)のデータフロー図**。`sync` を本文を描くたびに呼ぶ(冪等)。
 */
export class DataflowLineageControl {
  private slot: HTMLElement | null = null;
  private host: HTMLElement | null = null;
  private body: string | null = null;
  private lid: string | null = null;
  private open = false;
  private lineage: DataflowLineage | null = null;
  private offSettled: (() => void) | null = null;
  /** 札の更新を聞いている評価器(⚠ 面が評価器を作り直したら聞き直す)。 */
  private subscribed: DataflowEngine | null = null;
  private redrawQueued = false;
  private readonly bound = new WeakSet<HTMLElement>();
  /** SVG の矢じりの id の接頭辞(主の枠と留めた枠で図を並べても id が重ならない)。 */
  private readonly idPrefix = `pkc-lineage-${String((controlSeq += 1))}`;

  constructor(private readonly getEngine: () => DataflowEngine) {}

  /** いま開いているか(test と復元のため)。 */
  get isOpen(): boolean {
    return this.open;
  }

  /**
   * 本文を描いた後に呼ぶ。
   * @param slot 本文の器の外の置き場
   * @param host 本文の器(跳ぶ先を探す)
   */
  sync(slot: HTMLElement, host: HTMLElement, lid: string, body: string): void {
    if (this.lid !== lid) {
      // 🔴 別のノートへ移ったら閉じる(開いたままの図を別のノートで出さない)
      this.open = false;
      this.unsubscribe();
    }
    this.slot = slot;
    this.host = host;
    this.lid = lid;
    this.body = body;
    slot.setAttribute(LINEAGE_SLOT_ATTR, '');
    // 🔴 定常コスト 0 の門 ── 印が無いノートでは評価器も DAG も作らない
    if (!mayHaveDataflow(body)) {
      this.clear();
      return;
    }
    const graph = this.getEngine().graph(body);
    if (graph.datasets.size === 0 && graph.views.size === 0) {
      this.clear();
      return;
    }
    this.lineage = null; // 本文が変わったかもしれない ── 開いたときに組む
    this.bind(slot);
    this.paint();
  }

  /** 置き場を空にする(ボタンも出さない)。 */
  private clear(): void {
    this.unsubscribe();
    // ⚠ 印が消えたら閉じる(同じノートで印が戻ったとき、勝手に開いた形で出さない)
    this.open = false;
    this.lineage = null;
    if (this.slot !== null) {
      this.slot.textContent = '';
      this.slot.hidden = true;
    }
  }

  private unsubscribe(): void {
    this.offSettled?.();
    this.offSettled = null;
    this.subscribed = null;
  }

  private bind(slot: HTMLElement): void {
    if (this.bound.has(slot)) return;
    this.bound.add(slot);
    slot.addEventListener('click', (ev) => {
      const t = ev.target as Element | null;
      if (t === null || typeof t.closest !== 'function') return;
      if (t.closest('[data-pkc-lineage-toggle]') !== null) {
        ev.preventDefault();
        this.toggle();
        return;
      }
      if (t.closest('[data-pkc-lineage-close]') !== null) {
        ev.preventDefault();
        this.setOpen(false);
        slot.querySelector<HTMLElement>('[data-pkc-lineage-toggle]')?.focus();
        return;
      }
      const jump = t.closest('[data-pkc-lineage-line]');
      if (jump !== null) {
        ev.preventDefault();
        this.jump(Number(jump.getAttribute('data-pkc-lineage-line')));
      }
    });
    slot.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const t = ev.target as Element | null;
      const node = t?.closest?.('[data-pkc-lineage-node]');
      if (node === null || node === undefined) return;
      ev.preventDefault();
      this.jump(Number(node.getAttribute('data-pkc-lineage-line')));
    });
  }

  private jump(line: number): void {
    if (!Number.isFinite(line) || this.host === null || this.body === null) return;
    jumpToBlock(this.host, this.body, line);
  }

  toggle(): void {
    this.setOpen(!this.open);
  }

  setOpen(open: boolean): void {
    this.open = open;
    if (!open) this.unsubscribe();
    this.paint();
  }

  private ensureLineage(): DataflowLineage | null {
    if (this.body === null) return null;
    this.lineage ??= buildDataflowLineage(this.body, this.getEngine().graph(this.body), knownAssetByteSize);
    return this.lineage;
  }

  private paint(): void {
    const slot = this.slot;
    if (slot === null || this.body === null) return;
    const graph = this.getEngine().graph(this.body);
    const count = graph.datasets.size + graph.views.size;
    const doc = slot.ownerDocument;
    slot.hidden = false;
    // ⚠ 描き直しても横に転がした位置と、ボタン・ノードの焦点は保つ
    const keptLeft = slot.querySelector<HTMLElement>('[data-pkc-lineage-scroll]')?.scrollLeft ?? 0;
    const active = slot.ownerDocument.activeElement;
    const keptFocus =
      active !== null && slot.contains(active)
        ? active.hasAttribute('data-pkc-lineage-toggle')
          ? 'toggle'
          : active.getAttribute('data-pkc-lineage-node')
        : null;
    slot.textContent = '';
    const bar = doc.createElement('div');
    bar.setAttribute('data-pkc-lineage-bar', '');
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-pkc-lineage-toggle', '');
    btn.setAttribute('aria-expanded', String(this.open));
    btn.title = 'データセット・ビュー・グラフ・ツールのつながりを図で見ます';
    const label = doc.createElement('span');
    label.textContent = 'データフロー図';
    const badge = doc.createElement('span');
    badge.setAttribute('data-pkc-lineage-count', '');
    badge.setAttribute('aria-label', `${String(count)} 件`);
    badge.textContent = String(count);
    btn.append(label, badge);
    bar.append(btn);
    const errors = graph.diagnostics.length;
    if (errors > 0) {
      const warn = doc.createElement('span');
      warn.setAttribute('data-pkc-lineage-warn', '');
      warn.textContent = `問題 ${String(errors)} 件`;
      bar.append(warn);
    }
    // 🔴 DuckDB の事前予告(#2162 §3)── 評価の前に、初回の読込・通信が要るビューを言う。
    //   ⚠ 本文から読める形(形式・本文の表の升の数)と、手元に控えた添付の大きさ(#2186 ③)だけで決める。DuckDB は起動しない・添付は読まない。
    //   SQLite だけのノートでは何も出さない(静けさを保つ)。
    const duck = forecastDuckDbViews(graph, knownAssetByteSize);
    if (duck.length > 0) {
      const note = doc.createElement('span');
      note.setAttribute('data-pkc-lineage-duckdb', '');
      note.textContent = `${DUCKDB_FORECAST_NOTE} ${String(duck.length)} 件`;
      note.title = [
        '初回は DuckDB の読み込みに数秒と通信が必要です(オフラインでは評価できません)',
        ...duck.map((d) => `ビュー「${d.name}」: ${DUCKDB_FORECAST_REASON_TEXT[d.reason]}`),
      ].join('\n');
      bar.append(note);
    }
    slot.append(bar);
    if (keptFocus === 'toggle') btn.focus({ preventScroll: true });
    if (!this.open) return;
    const lineage = this.ensureLineage();
    if (lineage === null || lineage.empty) return;
    const panel = doc.createElement('section');
    panel.setAttribute('data-pkc-lineage-panel', '');
    panel.setAttribute('aria-label', 'データフロー図');
    const head = doc.createElement('div');
    head.setAttribute('data-pkc-lineage-head', '');
    const title = doc.createElement('strong');
    title.textContent = 'データフロー図';
    const legend = doc.createElement('span');
    legend.setAttribute('data-pkc-lineage-legend', '');
    legend.textContent = `データセット ${String(lineage.counts.datasets)} → ビュー ${String(lineage.counts.views)} → グラフ・ツール ${String(lineage.counts.consumers)}。ノードを押すと本文の該当箇所へ移動します`;
    const close = doc.createElement('button');
    close.type = 'button';
    close.setAttribute('data-pkc-lineage-close', '');
    close.setAttribute('aria-label', 'データフロー図を閉じる');
    close.title = '閉じる';
    close.textContent = '×';
    head.append(title, legend, close);
    const scroll = doc.createElement('div');
    scroll.setAttribute('data-pkc-lineage-scroll', '');
    const engine = this.getEngine();
    // ⚠ 字は純関数が全部エスケープして組んだ SVG(本文の字が属性や要素として解釈されることはない)
    scroll.innerHTML = renderDataflowLineageSvg(layoutDataflowLineage(lineage), engine.settledStatus(), this.idPrefix);
    panel.append(head, scroll);
    if (lineage.problems.length > 0) {
      const list = doc.createElement('ul');
      list.setAttribute('data-pkc-lineage-problems', '');
      for (const p of lineage.problems) {
        const li = doc.createElement('li');
        const go = doc.createElement('button');
        go.type = 'button';
        go.setAttribute('data-pkc-lineage-line', String(p.line));
        go.textContent = `${String(p.line + 1)} 行目`;
        const why = doc.createElement('span');
        why.textContent = p.why;
        li.append(go, why);
        list.append(li);
      }
      panel.append(list);
    }
    slot.append(panel);
    scroll.scrollLeft = keptLeft;
    if (keptFocus !== null && keptFocus !== 'toggle') focusNode(scroll, keptFocus);
    if (this.subscribed !== engine) {
      this.unsubscribe();
      this.subscribed = engine;
      this.offSettled = engine.onSettled(() => this.queueRedraw());
    }
  }

  /** 評価が終わったら札を描き直す(同じ瞬間に何本終わっても 1 回)。 */
  private queueRedraw(): void {
    if (this.redrawQueued) return;
    this.redrawQueued = true;
    queueMicrotask(() => {
      this.redrawQueued = false;
      if (!this.open || this.slot === null || this.body === null) return;
      const scroll = this.slot.querySelector<HTMLElement>('[data-pkc-lineage-scroll]');
      const lineage = this.ensureLineage();
      if (scroll === null || lineage === null || lineage.empty) return;
      // ⚠ フォーカスしていたノードを描き直しの後も保つ
      const focused = this.slot.ownerDocument.activeElement?.getAttribute?.('data-pkc-lineage-node') ?? null;
      const left = scroll.scrollLeft;
      scroll.innerHTML = renderDataflowLineageSvg(layoutDataflowLineage(lineage), this.getEngine().settledStatus(), this.idPrefix);
      scroll.scrollLeft = left;
      if (focused !== null) focusNode(scroll, focused);
    });
  }

  /** 全部手放す(面を捨てるとき)。 */
  dispose(): void {
    this.unsubscribe();
    this.slot = null;
    this.host = null;
    this.body = null;
    this.lid = null;
    this.lineage = null;
    this.open = false;
  }
}
