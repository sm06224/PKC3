/** @vitest-environment happy-dom */
/**
 * 🔴 v4.0 仕上げ PR-D ── 追加した HTML ツール 2 種(表の検索・作業タイマー)を、台本ごと実際に動かして確かめる。
 * 箱の中と同じく `window.localStorage` と `window.pkcWidget.readTables()` だけに頼る。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WIDGET_TEMPLATES } from '../../../src/features/markdown/widget-templates';

function mount(baseId: string, tables?: unknown[]): void {
  const t = WIDGET_TEMPLATES.find((x) => x.baseId === baseId)!;
  const markup = t.html.replace(/<script>[\s\S]*?<\/script>/g, '');
  document.body.innerHTML = markup;
  (window as unknown as { pkcWidget?: unknown }).pkcWidget =
    tables === undefined ? undefined : { readTables: () => Promise.resolve(tables) };
  for (const m of t.html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(m[1]!)();
}
const $ = (id: string): HTMLElement => document.getElementById(id)!;
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
  document.body.innerHTML = '';
});

describe('表の検索・絞り込み', () => {
  const TABLES = [
    { index: 0, kind: 'markdown', headers: ['案件', '担当'], rows: [['受付の改修', '佐藤'], ['帳票の自動化', '高橋'], ['受付の案内', '田中']], truncated: false },
    { index: 1, kind: 'csv', headers: ['a'], rows: [['x']], truncated: false },
  ];

  it('🔴 語で行を絞り、件数を出し、語を保存する(空白区切りは全部を含む行)', async () => {
    mount('table-filter', TABLES);
    await flush();
    expect($('count').textContent).toBe('3 / 3 行');
    const q = $('q') as HTMLInputElement;
    q.value = '受付';
    q.dispatchEvent(new Event('input'));
    expect($('count').textContent).toBe('2 / 3 行');
    expect($('out').querySelectorAll('mark')).toHaveLength(2);
    q.value = '受付 田中';
    q.dispatchEvent(new Event('input'));
    expect($('count').textContent).toBe('1 / 3 行');
    expect(window.localStorage.getItem('query')).toBe('受付 田中');
  });

  it('表を切り替えられ、表が無いときは書き方を案内する', async () => {
    mount('table-filter', TABLES);
    await flush();
    const pick = $('pick') as HTMLSelectElement;
    expect(pick.options).toHaveLength(2);
    pick.value = '1';
    pick.dispatchEvent(new Event('change'));
    expect($('count').textContent).toBe('1 / 1 行');
    mount('table-filter', []);
    await flush();
    expect($('out').textContent).toContain('このノートに表がありません');
  });
});

describe('作業タイマー', () => {
  it('🔴 開始で減り、一時停止で setInterval を解く(止まっている間は何も動かない)', () => {
    vi.useFakeTimers();
    const clear = vi.spyOn(window, 'clearInterval');
    mount('pomodoro');
    expect($('clock').textContent).toBe('25:00');
    $('start').click();
    expect($('start').textContent).toBe('一時停止');
    vi.advanceTimersByTime(61_000);
    expect($('clock').textContent).toBe('23:59');
    $('start').click();
    expect(clear).toHaveBeenCalled();
    expect(vi.getTimerCount(), '止めたのにタイマーが残っている').toBe(0);
    vi.advanceTimersByTime(120_000);
    expect($('clock').textContent).toBe('23:59');
  });

  it('🔴 作業が終わると回数が 1 増えて保存され、休憩に切り替わる', () => {
    vi.useFakeTimers();
    mount('pomodoro');
    const w = $('work') as HTMLInputElement;
    w.value = '1';
    w.dispatchEvent(new Event('change'));
    $('start').click();
    vi.advanceTimersByTime(61_000);
    expect($('mode').textContent).toBe('休憩');
    expect($('sets').textContent).toBe('完了 1 回');
    expect(window.localStorage.getItem('sets')).toBe('1');
    expect(vi.getTimerCount()).toBe(0);
    expect($('clock').textContent).toBe('05:00');
  });
});

describe('ビュー集計(v4.2 PR-5)', () => {
  type View = { ok: true; name: string; kind: 'view' | 'dataset'; columns: string[]; rows: (string | number | null)[][]; columnTypes: (string | null)[]; truncated: boolean };
  const VIEW: View = {
    ok: true,
    name: '地域別',
    kind: 'view',
    columns: ['地域', '実績', '目標'],
    rows: [['西日本', 335, 360], ['東日本', 420, 400]],
    columnTypes: ['TEXT', 'REAL', 'INTEGER'],
    truncated: false,
  };
  function mountView(items: unknown[], answers: Record<string, unknown>): string[] {
    const asked: string[] = [];
    const t = WIDGET_TEMPLATES.find((x) => x.baseId === 'view-explorer')!;
    document.body.innerHTML = t.html.replace(/<script>[\s\S]*?<\/script>/g, '');
    (window as unknown as { pkcWidget?: unknown }).pkcWidget = {
      listViews: () => Promise.resolve({ items, diagnosticsCount: 0 }),
      readView: (n: string) => {
        asked.push(n);
        return Promise.resolve(answers[n] ?? { ok: false, error: '見つかりません' });
      },
    };
    for (const m of t.html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(m[1]!)();
    return asked;
  }

  it('🔴 一覧をプルダウンに並べ、既定は最後のビュー。行数・数値の列の合計 / 平均・先頭の行を出す', async () => {
    const asked = mountView(
      [{ name: '売上', kind: 'dataset' }, { name: '地域別', kind: 'view', deps: ['売上'] }],
      { 地域別: VIEW },
    );
    await flush();
    await flush();
    const pick = $('pick') as HTMLSelectElement;
    expect([...pick.options].map((o) => o.textContent)).toEqual(['表 売上', 'ビュー 地域別']);
    expect(asked).toEqual(['地域別']);
    expect($('meta').getAttribute('data-view-rows')).toBe('2');
    expect($('meta').textContent).toContain('ビュー「地域別」:2 行');
    const sums = [...$('out').querySelectorAll('td[data-sum]')].map((td) => [td.getAttribute('data-col'), td.getAttribute('data-sum')]);
    expect(sums).toEqual([['実績', '755'], ['目標', '760']]);
    expect($('out').textContent).toContain('平均 377.5');
    expect($('out').textContent).toContain('東日本');
  });

  it('🔴 選び直すと読み直し、選んだ名前を保存する。断りはそのまま理由を出す', async () => {
    const asked = mountView(
      [{ name: '売上', kind: 'dataset' }, { name: '地域別', kind: 'view' }],
      { 地域別: VIEW, 売上: { ok: false, error: 'データセット「売上」の添付が見つかりません' } },
    );
    await flush();
    const pick = $('pick') as HTMLSelectElement;
    pick.value = '売上';
    pick.dispatchEvent(new Event('change'));
    await flush();
    expect(asked).toEqual(['地域別', '売上']);
    expect(window.localStorage.getItem('view')).toBe('売上');
    expect($('out').textContent).toBe('データセット「売上」の添付が見つかりません');
    // 「更新」で一覧から読み直す(保存した名前を選ぶ)
    $('reload').click();
    await flush();
    await flush();
    expect(asked.at(-1)).toBe('売上');
  });

  it('名前付きの表やビューが無いノートでは書き方を案内する(読みに行かない)', async () => {
    const asked = mountView([], {});
    await flush();
    expect(asked).toEqual([]);
    expect($('out').textContent).toContain('このノートには名前付きの表やビューがありません');
  });

  it('pkcWidget の無い所(古い親)でも落ちずに案内する', async () => {
    const t = WIDGET_TEMPLATES.find((x) => x.baseId === 'view-explorer')!;
    document.body.innerHTML = t.html.replace(/<script>[\s\S]*?<\/script>/g, '');
    (window as unknown as { pkcWidget?: unknown }).pkcWidget = undefined;
    for (const m of t.html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(m[1]!)();
    await flush();
    expect($('out').textContent).toContain('このノートには名前付きの表やビューがありません');
  });
});

describe('チェックリスト(v4.2 PR-9 ⑥-3)', () => {
  it('🔴 項目の字を押しても完了が切り替わる(箱と字を <label> で包んで当たり判定を広げる)', () => {
    mount('checklist');
    ($('text') as HTMLInputElement).value = '見積を送る';
    $('add').click();
    const li = $('list').querySelector('li')!;
    const wrap = li.querySelector('label')!;
    const cb = wrap.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(wrap.contains(cb)).toBe(true);
    expect(wrap.textContent).toBe('見積を送る');
    expect(cb.style.minWidth).toBe('16px');
    expect(cb.style.minHeight).toBe('16px');
    expect(cb.style.cursor).toBe('pointer');
    // 字(span)を押す ── <label> が箱へ渡す
    wrap.querySelector('span')!.click();
    expect(JSON.parse(window.localStorage.getItem('items') ?? '[]')).toEqual([{ text: '見積を送る', done: true }]);
    // ⚠ 削除ボタンは <label> の外(押しても完了が切り替わらない)
    expect(wrap.contains(li.querySelector('button'))).toBe(false);
  });
});
