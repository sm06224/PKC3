/**
 * HTML ツールのテンプレート(v4.0 Phase 2 / PR-08)。
 *
 * 守る主張:
 * 1. 4 種が並び、どれも `id=` 付きの ```html の囲みとして入る(本文に入れると保存つきのウィジェットとして描かれる)
 * 2. 外部 CDN ゼロ(外へ取りに行く記述が無い)・テーマの変数(`--pkc-*`)で書く
 * 3. 台本が構文として読める
 * 4. `nextWidgetId` は同じノートで使われていない id を採る
 */
import { describe, expect, it } from 'vitest';
import { nextWidgetId, usedWidgetIds, widgetTemplateBlock, WIDGET_TEMPLATES } from '../../../src/features/markdown/widget-templates';
import { renderMarkdown } from '../../../src/features/markdown/markdown-render';
import { allFences } from '../../../src/features/markdown/source-blocks';

describe('WIDGET_TEMPLATES', () => {
  it('7 種(並び順も正本どおり)', () => {
    expect(WIDGET_TEMPLATES.map((t) => t.baseId)).toEqual([
      'tracker',
      'checklist',
      'calculator',
      'table-summary',
      'table-filter',
      'pomodoro',
      'view-explorer',
    ]);
    expect(WIDGET_TEMPLATES.map((t) => t.label)).toEqual([
      '進捗カウンター',
      'チェックリスト',
      '簡易電卓',
      '表の集計',
      '表の絞り込み',
      '作業タイマー',
      'ビュー集計',
    ]);
  });

  it('🔴 名前と補足は短い(v4.2 PR-1 ── 一覧の行が長くて読めない、の再発止め)', () => {
    for (const t of WIDGET_TEMPLATES) {
      expect([...t.label].length, t.baseId).toBeLessThanOrEqual(12);
      expect([...t.hint].length, t.baseId).toBeGreaterThan(0);
      expect([...t.hint].length, t.baseId).toBeLessThanOrEqual(22);
      // 補足は 1 句(文の終わり・括弧の連結を持たない)
      expect(t.hint, t.baseId).not.toMatch(/[。()（）]/);
      expect(t.label, t.baseId).not.toMatch(/[()（）]/);
    }
  });

  for (const t of WIDGET_TEMPLATES) {
    describe(t.baseId, () => {
      const block = widgetTemplateBlock(t, t.baseId);
      it('🔴 1 つの閉じた ```html id= の囲みになり、保存つきの器で描かれる', () => {
        const fences = allFences(block);
        expect(fences).toHaveLength(1);
        expect(fences[0]!.open).toBe(false);
        expect(block.startsWith(`\`\`\`html id="${t.baseId}"\n`)).toBe(true);
        const html = renderMarkdown(block, { liveWidgets: true });
        expect(html).toContain(`data-pkc-widget-id="${t.baseId}"`);
        expect(html).toContain('data-pkc-widget-live="1"');
      });
      it('🔴 外部 CDN ゼロ・テーマの変数で書く', () => {
        expect(t.html).not.toMatch(/<script[^>]*\bsrc=/i);
        expect(t.html).not.toMatch(/<link\b/i);
        expect(t.html).not.toMatch(/https?:\/\//i);
        expect(t.html).not.toMatch(/\bfetch\(|XMLHttpRequest|import\(/);
        expect(t.html).toContain('var(--pkc-accent');
        expect(t.html).toContain('var(--pkc-fg');
        // ⚠ 箱は allow-forms を持たない ── <form> の送信に頼らない
        expect(t.html).not.toMatch(/<form\b/i);
      });
      it('台本が構文として読める', () => {
        const scripts = [...t.html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
        expect(scripts.length).toBeGreaterThan(0);
        for (const src of scripts) expect(() => new Function(src)).not.toThrow();
      });
    });
  }

  it('🔴 ビュー集計は listViews / readView だけで読む(SQL を箱から送らない・選んだ名前を保存する)', () => {
    const t = WIDGET_TEMPLATES.find((x) => x.baseId === 'view-explorer')!;
    expect(t.hint).toBe('ノートのビューを表・合計で見る');
    expect(t.html).toContain('W.listViews()');
    expect(t.html).toContain('W.readView(pick)');
    expect(t.html).toContain("S.setItem('view'");
    expect(t.html).not.toMatch(/readTables|\bSELECT\s|\bFROM\s/);
  });

  it('🔴 表の検索・絞り込みは readTables で同じノートの表を読み、語と選んだ表を保存する', () => {
    const t = WIDGET_TEMPLATES.find((x) => x.baseId === 'table-filter')!;
    expect(t.html).toContain('window.pkcWidget.readTables()');
    expect(t.html).toContain("S.setItem('query'");
    expect(t.html).toContain("S.setItem('table'");
    // ⚠ template literal の中の \\s が字のまま残る(\s だと「s」に化けて空白で区切れない)
    expect(t.html).toContain('split(/\\s+/)');
  });

  it('🔴 作業タイマーは止めている間 setInterval を解き、回数を localStorage に残す', () => {
    const t = WIDGET_TEMPLATES.find((x) => x.baseId === 'pomodoro')!;
    expect(t.html).toContain('clearInterval(timer)');
    expect(t.html).toContain("S.setItem('sets'");
    expect(t.hint).toBe('25 分作業 / 5 分休憩の計測');
  });

  it('ノート内テーブル集計は readTables で同じノートの表を読む', () => {
    const t = WIDGET_TEMPLATES.find((x) => x.baseId === 'table-summary')!;
    expect(t.html).toContain('window.pkcWidget.readTables()');
  });
});

describe('nextWidgetId', () => {
  it('🔴 使われていなければ baseId のまま', () => {
    expect(nextWidgetId('', 'tracker')).toBe('tracker');
    expect(nextWidgetId('```html id="checklist"\n```\n', 'tracker')).toBe('tracker');
  });
  it('🔴 使われていれば -2, -3 … と採る(本体と状態ブロックの両方を見る)', () => {
    const one = '```html id="tracker"\nx\n```\n';
    expect(nextWidgetId(one, 'tracker')).toBe('tracker-2');
    const two = `${one}\n\`\`\`html id="tracker-2"\nx\n\`\`\`\n`;
    expect(nextWidgetId(two, 'tracker')).toBe('tracker-3');
    // 本体を消しても状態ブロックが残っていれば、その id は避ける
    expect(nextWidgetId('```json widget-state="tracker"\n{}\n```\n', 'tracker')).toBe('tracker-2');
    // react / jsx の id も数える
    expect(nextWidgetId('```react id="tracker"\nx\n```\n', 'tracker')).toBe('tracker-2');
  });
  it('2 つ続けて入れても id が衝突しない', () => {
    const t = WIDGET_TEMPLATES[0]!;
    let body = '';
    for (let i = 0; i < 3; i++) body += widgetTemplateBlock(t, nextWidgetId(body, t.baseId)) + '\n';
    expect([...usedWidgetIds(body)].sort()).toEqual(['tracker', 'tracker-2', 'tracker-3']);
  });
});
