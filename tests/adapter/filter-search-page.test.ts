/**
 * 🔴 **左の一覧の絞り込みから、抜粋つきの「探す」を開く**(#2216 の 5)。
 *
 * 左の一覧は題名だけを並べる ── 似た題名が並ぶと、本文のどこに当たったかが分からず選べない。
 * 「探す」の面は当たった所の抜粋を出すので、**同じ語を運んで**そちらを開く(打ち直させない)。
 *
 * 守ること:
 * ① 語で 1 件以上当たっている間、「絞り込み中」の行に「抜粋つきで見る」が出る(0 件・語なしでは出ない)
 * ② 押すと `services.openSearchWindow` に**いまの語**が渡る(前後の空白は落とす)
 * ③ 窓を開く口が無い配線では、黙らずに理由を出す
 * ④ URL: 探す面(`view=search`)はノートが無くても `find` を運ぶ / 他の面は今までどおり運ばない
 * ⑤ 開いた窓: 面を開いた**後**に欄へ語を入れ、使った語はアドレスから外す
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { bindActions, type BinderServices } from '../../src/adapter/ui/actions/binder';
import { KeymapStore } from '../../src/adapter/ui/render/keymap';
import { OpenInEditStore } from '../../src/adapter/ui/render/open-in-edit';
import { FilerRenderer } from '../../src/adapter/ui/render/filer';
import {
  dropViewFindFromHash,
  dropViewFromHash,
  dropViewWindowToken,
  formatViewDeepLink,
  parseViewDeepLinkFind,
} from '../../src/features/link/permalink';
import { connectViewDeepLink, type DeepLinkTarget } from '../../src/adapter/platform/deep-link';

function mem(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

function meta(lid: string, order: number, title: string): EntryMeta {
  return {
    lid,
    title,
    archetype: 'text',
    createdAt: null,
    updatedAt: null,
    entryOrder: order,
    status: null,
    date: null,
    archived: false,
    bodyChars: null,
  };
}

const METAS = [meta('a', 1, 'りんごの話'), meta('b', 2, 'りんごの値段'), meta('c', 3, 'みかん')];

describe('左の一覧の「抜粋つきで見る」', () => {
  let root: HTMLElement;
  let host: HTMLElement;
  let d: Dispatcher;
  let opened: string[];
  let fails: string[];

  function boot(services: Partial<BinderServices>): void {
    document.body.innerHTML = '';
    root = document.createElement('div');
    root.setAttribute('data-pkc-slot', 'root');
    document.body.append(root);
    d = new Dispatcher();
    host = buildShell(root).browseHost;
    bindActions(root, d, services as BinderServices, new KeymapStore(mem()), new OpenInEditStore(mem()));
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: METAS, relations: [] });
    const filer = new FilerRenderer(host);
    d.onState((st) => {
      filer.render(st);
      const e = st.error;
      if (e) fails.push(JSON.stringify(e));
    });
    filer.render(d.getState());
  }

  beforeEach(() => {
    opened = [];
    fails = [];
    boot({ openSearchWindow: (q: string) => void opened.push(q) });
  });

  const btn = (): HTMLButtonElement | null =>
    host.querySelector<HTMLButtonElement>('[data-pkc-field="filer-filter-line"] [data-pkc-field="filer-search-page"]');

  it('🔴 語で当たっている間は出て、押すといまの語(前後の空白を落として)で「探す」を開く', () => {
    d.dispatch({ type: 'SET_ENTRY_FILTER', query: '  りんご ' });
    const b = btn();
    expect(b, '「抜粋つきで見る」が出ていない').not.toBeNull();
    expect(b!.textContent).toBe('抜粋つきで見る');
    expect(b!.getAttribute('data-pkc-action')).toBe('open-search-with-filter');
    expect(b!.title).not.toBe('');
    b!.click();
    expect(opened).toEqual(['りんご']);
  });

  it('対照群: 語が無いとき・当たりが 0 件のときは出ない', () => {
    expect(btn(), '語が無いのに出ている').toBeNull();
    d.dispatch({ type: 'SET_ENTRY_FILTER', query: 'zzzz' });
    d.dispatch({ type: 'SET_SEARCH_HITS', query: 'zzzz', lids: [], truncated: false });
    expect(btn(), '0 件なのに出ている').toBeNull();
  });

  it('🔴 窓を開く口が無い配線では、黙らずに理由を出す', () => {
    boot({});
    d.dispatch({ type: 'SET_ENTRY_FILTER', query: 'りんご' });
    btn()!.click();
    expect(opened).toEqual([]);
    expect(fails.join('\n')).toContain('別のウィンドウを開けませんでした');
  });
});

describe('URL: 探す面は語だけでも運ぶ', () => {
  const BASE = 'https://example.test/pkc/';
  it('🔴 view=search はノートが無くても find を載せる(日本語も往復する)', () => {
    const url = formatViewDeepLink(BASE, 'search', { token: 'tok', find: 'りんご 値段' })!;
    expect(url).toContain('view=search');
    expect(parseViewDeepLinkFind(url.slice(url.indexOf('#')))).toBe('りんご 値段');
  });
  it('対照群: ほかの面はノートが無ければ今までどおり運ばない / 空の語は載せない', () => {
    expect(formatViewDeepLink(BASE, 'schedule', { token: 'tok', find: 'りんご' })!).not.toContain('find=');
    expect(formatViewDeepLink(BASE, 'search', { token: 'tok', find: '' })!).not.toContain('find=');
  });
});

describe('開いた窓: 探す面の欄に語を入れる', () => {
  function bench(hash: string) {
    const log: string[] = [];
    const target: DeepLinkTarget & { hash: string } = {
      hash,
      clearHash: () => {
        target.hash = dropViewFromHash(target.hash);
      },
      dropToken: () => {
        target.hash = dropViewWindowToken(target.hash);
      },
      dropFind: () => {
        log.push('dropFind');
        target.hash = dropViewFindFromHash(target.hash);
      },
      setEntry: () => {},
      restoreHash: (h) => {
        target.hash = h;
      },
    };
    connectViewDeepLink({
      openView: (m) => log.push(`open:${m}`),
      searchJump: (lid, find) => log.push(`jump:${lid}:${find}`),
      searchPageQuery: (q) => log.push(`query:${q}`),
      fail: (m) => log.push(`fail:${m}`),
      onViewChange: () => () => {},
      onSelectedEntry: () => () => {},
      target,
    });
    return { log, target };
  }

  it('🔴 面を開いた「後」に語を入れ、すぐアドレスから外す', () => {
    const { log, target } = bench('#pkc?view=search&w=tok&find=%E3%82%8A%E3%82%93%E3%81%94');
    expect(log).toEqual(['open:search', 'query:りんご', 'dropFind']);
    expect(parseViewDeepLinkFind(target.hash)).toBeNull();
  });

  it('対照群: 語の無い探す面・ほかの面の find では入れない(本文へ塗る searchJump も撃たない)', () => {
    expect(bench('#pkc?view=search&w=tok').log).toEqual(['open:search']);
    const other = bench('#pkc?view=schedule&find=x').log;
    expect(other.some((l) => l.startsWith('query:') || l.startsWith('jump'))).toBe(false);
  });
});
