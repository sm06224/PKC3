/** @vitest-environment happy-dom */
/**
 * v4.2 PR-9 ⑤: 🔴 **HTML ツールの枠に短い識別名を出す**(並べても `HTML` ばかりで見分けられなかった)。
 *
 * - 保存つきの面(閲覧): ウィジェットの行の `HTML` → `HTML · tracker`(`id=`)/ `HTML · 表.html`(添付のファイル名)
 * - 保存しない面(プレビュー・書き出し): 言語バッジ `html` → `html · tracker`
 * - ⚠ `id=` も添付も無い素の ` ```html ` は従来どおり(属性を足さない ── 出力は不変)
 */
import { afterEach, describe, expect, it } from 'vitest';
import { renderMarkdown, RENDER_NAME_ATTR } from '../../src/features/markdown/markdown-render';
import { applyCodeLangBadges } from '../../src/adapter/ui/render/code-lang';
import { attachWidgetBar, setWidgetNoteHost, WIDGET_NAME_ATTR } from '../../src/adapter/ui/render/widget-bridge';

afterEach(() => setWidgetNoteHost(null));

function rendered(md: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = renderMarkdown(md);
  applyCodeLangBadges(root);
  return root;
}

describe('保存しない面(プレビュー・書き出し)の言語バッジ', () => {
  it('🔴 ` ```html id="tracker" ` は `html · tracker`', () => {
    const root = rendered('```html id="tracker"\n<p>x</p>\n```\n');
    const block = root.querySelector('.pkc-md-block')!;
    expect(block.getAttribute(RENDER_NAME_ATTR)).toBe('tracker');
    expect(block.querySelector('.pkc-code-lang')?.textContent).toBe('html · tracker');
  });

  it('⚠ 素の ` ```html ` は `html` のまま・属性も足さない', () => {
    const root = rendered('```html\n<p>x</p>\n```\n');
    const block = root.querySelector('.pkc-md-block')!;
    expect(block.hasAttribute(RENDER_NAME_ATTR)).toBe(false);
    expect(block.querySelector('.pkc-code-lang')?.textContent).toBe('html');
  });

  it('⚠ html 以外(svg)に id= と書いても名前は出さない', () => {
    const root = rendered('```svg id="x"\n<svg></svg>\n```\n');
    expect(root.querySelector(`[${RENDER_NAME_ATTR}]`)).toBeNull();
  });
});

describe('保存つきの面(閲覧)のウィジェットの行', () => {
  it('🔴 `id=` の在るウィジェットは行に id を添える', () => {
    const host = document.createElement('div');
    attachWidgetBar(host, { lid: 'L1', widgetId: 'tracker', remount: () => undefined });
    expect(host.querySelector('[data-pkc-field="widget-bar"]')?.getAttribute(WIDGET_NAME_ATTR)).toBe('tracker');
  });

  it('🔴 `id=` の無い添付の HTML は、添付のファイル名を後から添える', async () => {
    const KEY = `ast-${'e'.repeat(64)}`;
    setWidgetNoteHost({
      bodyOf: () => null,
      writeBlockReason: () => null,
      saveState: () => undefined,
      removeState: async () => false,
      fail: () => undefined,
      listNoteAssets: async () => [{ key: KEY, name: '集計ツール.html', mime: 'text/html', size: 10 }],
    });
    const host = document.createElement('div');
    attachWidgetBar(host, { lid: 'L1', widgetId: null, remount: () => undefined, download: () => undefined, assetKey: KEY });
    const bar = host.querySelector('[data-pkc-field="widget-bar"]')!;
    await new Promise((r) => setTimeout(r, 0));
    expect(bar.getAttribute(WIDGET_NAME_ATTR)).toBe('集計ツール.html');
  });

  it('⚠ 名前の引けない添付は `HTML` のまま(属性を足さない)', async () => {
    setWidgetNoteHost({
      bodyOf: () => null,
      writeBlockReason: () => null,
      saveState: () => undefined,
      removeState: async () => false,
      fail: () => undefined,
      listNoteAssets: async () => [],
    });
    const host = document.createElement('div');
    attachWidgetBar(host, { lid: 'L1', widgetId: null, remount: () => undefined, download: () => undefined, assetKey: `ast-${'f'.repeat(64)}` });
    await new Promise((r) => setTimeout(r, 0));
    expect(host.querySelector('[data-pkc-field="widget-bar"]')?.hasAttribute(WIDGET_NAME_ATTR)).toBe(false);
  });
});
