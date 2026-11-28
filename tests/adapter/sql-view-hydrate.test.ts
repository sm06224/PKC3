/** @vitest-environment happy-dom */
/**
 * 🔴 **本文の ` ```sql view=名前 ` の描画と、見えたときの評価**(#2115 Phase 1 / PR-3)。
 *
 * 評価の口は差し替えた版(何が渡ったかを記録する)── 実 SQLite で答えが合うことは
 * `dataflow-engine.test.ts` が見る。ここは描画・枠・開け閉め・正直な断り・定常コスト 0 を見る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';
import {
  SQL_EMBED_ATTR,
  SQL_VIEW_ATTR,
  SQL_VIEW_ERROR_FIELD,
  SQL_VIEW_OPEN_ATTR,
  SQL_VIEW_STATUS_FIELD,
  SQL_VIEW_TOGGLE_FIELD,
  sqlEmbedHostHtml,
} from '../../src/features/markdown/sql-embed';
import { SqlEmbedHydrator, setSqlEmbedRunner } from '../../src/adapter/ui/render/sql-embed-hydrate';
import { setDataflowAssetReader, setDataflowRunner } from '../../src/adapter/ui/render/dataflow-engine';
import type { DataflowEvalRequest, DataflowEvalResult } from '../../src/features/dataflow/eval-request';

const F = '```';
const body = (...lines: string[]): string => lines.join('\n');
const NOTE = (info: string): string =>
  body(
    `${F}csv name=売上`,
    '地域,金額',
    '東,100',
    '西,200',
    F,
    '',
    '%% dataset: 目標 %%',
    '| 地域 | 目標 |',
    '|---|---|',
    '| 東 | 120 |',
    '',
    `${F}${info}`,
    'SELECT s.地域, s.金額, t.目標 FROM 売上 s JOIN 目標 t ON s.地域 = t.地域',
    F,
  );

/** 渡った依頼を記録し、決まった答えを返す口。 */
const calls: DataflowEvalRequest[] = [];
const answer: DataflowEvalResult = {
  columns: ['地域', '金額', '目標'],
  rows: [
    ['東', 100, 120],
    ['西', 200, null],
  ],
  columnTypes: ['TEXT', 'INTEGER', 'INTEGER'],
  truncated: false,
  ms: 1,
};
const run = (input: DataflowEvalRequest): Promise<DataflowEvalResult> => {
  calls.push(input);
  return Promise.resolve(answer);
};

/** 見えたかを手で決める観測器。 */
const watchers: FakeIO[] = [];
class FakeIO {
  private readonly els = new Set<Element>();
  constructor(private readonly cb: (entries: Array<{ isIntersecting: boolean; target: Element }>) => void) {
    watchers.push(this);
  }
  observe(el: Element): void {
    this.els.add(el);
  }
  unobserve(el: Element): void {
    this.els.delete(el);
  }
  disconnect(): void {
    this.els.clear();
  }
  see(): void {
    this.cb([...this.els].map((target) => ({ isIntersecting: true, target })));
  }
}
const seeAll = (): void => {
  for (const w of watchers) w.see();
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

let root: HTMLElement;
function mount(b: string): HTMLElement {
  root = document.createElement('div');
  root.innerHTML = renderMarkdown(b);
  document.body.append(root);
  return root;
}
const viewHost = (): HTMLElement => {
  const h = root.querySelector<HTMLElement>(`[${SQL_VIEW_ATTR}]`);
  if (h === null) throw new Error('ビューの枠が無い');
  return h;
};
const statusOf = (h: HTMLElement): string =>
  h.querySelector(`[data-pkc-field="${SQL_VIEW_STATUS_FIELD}"]`)?.textContent ?? '';
const toggleOf = (h: HTMLElement): HTMLButtonElement | null =>
  h.querySelector<HTMLButtonElement>(`[data-pkc-field="${SQL_VIEW_TOGGLE_FIELD}"]`);

beforeEach(() => {
  calls.length = 0;
  watchers.length = 0;
  document.body.textContent = '';
  vi.stubGlobal('IntersectionObserver', FakeIO);
  setDataflowRunner(run);
  setDataflowAssetReader(() => Promise.resolve(null));
});
afterEach(() => {
  setDataflowRunner(null);
  setDataflowAssetReader(null);
  setSqlEmbedRunner(null);
  vi.unstubAllGlobals();
});

describe('描画(markdown-render)', () => {
  it('🔴 sql view=x は畳んだ枠、sql view=x embed / sql embed view=x は開いた枠(主 DB の埋め込みの器は置かない)', () => {
    const closed = renderMarkdown(NOTE('sql view=比較'));
    expect(closed).toContain(`${SQL_VIEW_ATTR}="比較"`);
    expect(closed).not.toContain(SQL_VIEW_OPEN_ATTR);
    expect(closed).not.toContain(`${SQL_EMBED_ATTR}=`);
    // コード枠そのものは残る
    expect(closed.replace(/<[^>]+>/g, '')).toContain('JOIN 目標');
    for (const info of ['sql view=比較 embed', 'sql embed view=比較', 'SQL Embed View=比較']) {
      const open = renderMarkdown(NOTE(info));
      expect(open, info).toContain(`${SQL_VIEW_ATTR}="比較" ${SQL_VIEW_OPEN_ATTR}="1"`);
      expect(open, info).not.toContain(`${SQL_EMBED_ATTR} `);
    }
  });

  it('⚠ 既存の sql embed / sql はそのまま(主 DB の器 / 色づけだけ)', () => {
    const embed = renderMarkdown(body(`${F}sql embed`, 'SELECT 1', F));
    expect(embed).toContain(sqlEmbedHostHtml('SELECT 1\n'));
    expect(embed).not.toContain(SQL_VIEW_ATTR);
    const plain = renderMarkdown(body(`${F}sql`, 'SELECT 1', F));
    expect(plain).not.toContain(SQL_VIEW_ATTR);
    expect(plain).not.toContain(SQL_EMBED_ATTR);
  });

  it('🔴 名前のコメントは <!-- --> も %% %% も描画に漏れない', () => {
    for (const label of ['<!-- dataset: 目標 -->', '%% dataset: 目標 %%']) {
      const html = renderMarkdown(body(label, '| a |', '|---|', '| 1 |'));
      expect(html, label).not.toContain('目標');
      expect(html, label).toContain('<table');
    }
  });
});

describe('見えたときの評価と枠', () => {
  it('🔴 既定は畳んで件数だけ ──「結果表を見る」で開き、「閉じる」で畳む', async () => {
    const b = NOTE('sql view=比較');
    mount(b);
    const h = new SqlEmbedHydrator();
    h.sync(root, b);
    await settle();
    expect(calls.length, '見える前に評価した').toBe(0);
    seeAll();
    await settle();
    expect(calls.length).toBe(1);
    expect(calls[0]!.target).toBe('比較');
    expect(calls[0]!.tables.map((t) => t.name)).toEqual(['売上', '目標']);
    const host = viewHost();
    expect(host.getAttribute('data-pkc-sql-view-state')).toBe('ready');
    expect(statusOf(host)).toContain('ビュー 比較 ← 売上, 目標 · 2 行 × 3 列');
    expect(host.querySelector('table')).toBeNull();
    expect(toggleOf(host)?.textContent).toBe('結果表を見る');
    toggleOf(host)!.click();
    expect(host.querySelectorAll('tbody tr').length).toBe(2);
    expect(host.textContent).toContain('(なし)');
    expect(toggleOf(host)?.textContent).toBe('閉じる');
    expect(toggleOf(host)?.getAttribute('aria-expanded')).toBe('true');
    // ⧉(コピー)は sql embed と同じ器
    expect(host.querySelector('.pkc-md-block[data-pkc-md-block-kind="table"] table')).not.toBeNull();
    toggleOf(host)!.click();
    expect(host.querySelector('table')).toBeNull();
    // 開け閉めでは評価し直さない
    expect(calls.length).toBe(1);
    h.release();
  });

  it('🔴 sql view=x embed / sql embed view=x は最初から表を出す', async () => {
    for (const info of ['sql view=比較 embed', 'sql embed view=比較']) {
      document.body.textContent = '';
      watchers.length = 0;
      const b = NOTE(info);
      mount(b);
      const h = new SqlEmbedHydrator({ eager: true });
      h.sync(root, b);
      await settle();
      const host = viewHost();
      expect(host.querySelectorAll('tbody tr').length, info).toBe(2);
      expect(toggleOf(host)?.textContent, info).toBe('閉じる');
      h.release();
    }
  });

  it('🔴 評価できない理由は空白にせず、正直に出す(未定義の参照・PKC の内部の表)', async () => {
    const missing = body(`${F}csv name=売上`, 'a', '1', F, `${F}sql view=v embed`, 'SELECT * FROM 売り上げ', F);
    mount(missing);
    const h = new SqlEmbedHydrator({ eager: true });
    h.sync(root, missing);
    await settle();
    const host = viewHost();
    expect(host.getAttribute('data-pkc-sql-view-state')).toBe('failed');
    const e = host.querySelector(`[data-pkc-field="${SQL_VIEW_ERROR_FIELD}"]`);
    expect(e?.getAttribute('role')).toBe('alert');
    expect(e?.textContent).toContain('売り上げ');
    expect(e?.textContent).toContain('売上');
    // ⚠ 断った回は評価の口まで届かない
    expect(calls.length).toBe(0);
    h.release();
  });

  it('評価の口が投げた失敗も枠に出す(PKC の内部の表 → 案内)', async () => {
    setDataflowRunner(() => Promise.reject(new Error('Error: no such table: entries')));
    const b = body(`${F}sql view=v`, 'SELECT * FROM entries', F);
    mount(b);
    const h = new SqlEmbedHydrator({ eager: true });
    h.sync(root, b);
    await settle();
    const e = viewHost().querySelector(`[data-pkc-field="${SQL_VIEW_ERROR_FIELD}"]`);
    expect(e?.textContent).toContain('このノートのデータセットとビューだけ');
    h.release();
  });

  it('🔴 定常コスト 0: ビューの無い本文では評価器を作らず、口も呼ばない', async () => {
    const b = body('# 見出し', `${F}csv name=売上`, 'a', '1', F, `${F}sql`, 'SELECT 1', F);
    mount(b);
    const h = new SqlEmbedHydrator({ eager: true });
    h.sync(root, b);
    await settle();
    expect(h.dataflowCacheSizeForTest).toBeNull();
    expect(calls.length).toBe(0);
    h.release();
  });

  it('🔴 無関係な段落の編集で描き直しても評価し直さない / 上流が変われば評価する / release で捨てる', async () => {
    const b = NOTE('sql view=比較 embed');
    mount(b);
    const h = new SqlEmbedHydrator({ eager: true });
    h.sync(root, b);
    await settle();
    expect(calls.length).toBe(1);
    // 無関係な段落を足して描き直す(枠は新しい節点)
    const edited = '関係のない段落\n\n' + b;
    document.body.textContent = '';
    mount(edited);
    h.sync(root, edited);
    await settle();
    expect(calls.length).toBe(1);
    expect(viewHost().querySelectorAll('tbody tr').length).toBe(2);
    // 上流のデータを変える
    const data = edited.replace('西,200', '西,300');
    document.body.textContent = '';
    mount(data);
    h.sync(root, data);
    await settle();
    expect(calls.length).toBe(2);
    expect(h.dataflowCacheSizeForTest).toBe(2);
    h.release();
    expect(h.dataflowCacheSizeForTest).toBeNull();
  });
});
