/**
 * 🔴 **書き出し 1 回ぶんのノート内データフローの評価器**(v4.2 Phase 3 / PR-6、#2115)。
 *
 * 閲覧用 HTML・配布パッケージ・Word / PowerPoint へ、` ```sql view= ` の答え・`ctx.views`・`"source": "view:…"` /
 * `"asset:…"` のグラフを焼くときに使う。評価は共通の窓口(`DataflowEngine` → `evaluateNoteDataflowTarget`)だけを通す。
 *
 * ## ⚠ 寿命
 *
 * - 評価器(キャッシュ)は**使う物が在ったときだけ**作る(ビューもグラフも無い書き出しでは何も作らない)。
 * - 書き出しの終わりに呼び手が `finally` で {@link ExportDataflow.release} を呼ぶ ── キャッシュを即座に捨てる。
 * - 添付は**書き出しの源**(`ArchiveSource.getAssetBlob`)から読む(画面の入れ物ではなく、書き出す物と同じ所)。
 */
import { DATAFLOW_VIEW_LIMITS } from '@features/dataflow/eval-request';
import type { PortableDataflow } from '@features/export/portable-dataflow';
import { DataflowEngine } from '../render/dataflow-engine';
import { WIDGET_DATAFLOW_LIMITS } from '../render/widget-bridge';
import type { GetAssetBlob } from '../render/viewer-3d';

/** GPU のグラフが参照するデータ(`ExportDeps.renderFigure` の 5 つ目)。 */
export interface FigureDataContext {
  /** 添付の CSV を読む口(`"source": "asset:…"`)。 */
  readonly getAssetBlob?: GetAssetBlob;
  /** そのノートの全文(`"source": "view:…"` / `"dataset:…"`)。 */
  readonly noteBody?: string;
  /** 書き出し 1 回ぶんの評価器。 */
  readonly dataflowEngine?: DataflowEngine;
}

export interface ExportDataflow {
  /** features 層(`portable-note.ts`)へ渡す口。 */
  readonly portable: PortableDataflow;
  /** GPU のグラフへ渡す材料(本文が無ければ添付の口だけ)。 */
  figureData(noteBody?: string): FigureDataContext;
  /** 全部手放す(キャッシュ・DAG)。⚠ 何度呼んでもよい。 */
  release(): void;
  /** test 用 ── 評価器を作ったか。 */
  readonly startedForTest: boolean;
}

/**
 * 書き出し 1 回ぶんの評価器を用意する(まだ何も作らない)。
 * @param getAssetBlob 書き出しの源の添付の口
 */
export function createExportDataflow(getAssetBlob: (key: string) => Promise<Blob | null>): ExportDataflow {
  let engine: DataflowEngine | null = null;
  const readAsset = async (key: string): Promise<Uint8Array | null> => {
    const b = await getAssetBlob(key).catch(() => null);
    return b === null ? null : new Uint8Array(await b.arrayBuffer());
  };
  const engineOf = (): DataflowEngine => (engine ??= new DataflowEngine({ readAsset }));
  const assetBlob: GetAssetBlob = async (key) => {
    const b = await getAssetBlob(key).catch(() => null);
    return b === null ? null : { blob: b };
  };
  return {
    portable: {
      evaluate: (body, name, use) =>
        engineOf().evaluate(body, name, { limits: use === 'widget' ? WIDGET_DATAFLOW_LIMITS : DATAFLOW_VIEW_LIMITS }),
    },
    figureData: (noteBody) =>
      noteBody === undefined ? { getAssetBlob: assetBlob } : { getAssetBlob: assetBlob, noteBody, dataflowEngine: engineOf() },
    release: () => {
      engine?.release();
      engine = null;
    },
    get startedForTest() {
      return engine !== null;
    },
  };
}
