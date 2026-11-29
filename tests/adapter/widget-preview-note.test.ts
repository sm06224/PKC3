/** @vitest-environment happy-dom */
/**
 * v4.2 PR-9 ④: 🔴 **編集プレビューでは添付 HTML の追加権限が効かない ── それを枠の上に書く**。
 *
 * 直す前: 編集プレビュー(`liveWidgets: false`)の箱は既定の CSP で組まれ、許可した外部スクリプトが
 * `BLOCKED: …` になって故障に見えた。⚠ 閲覧画面(`liveWidgets: true`)・埋め込み(`editPreview` 無し)には出さない。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';
import {
  hydrateFenceHosts,
  WIDGET_PREVIEW_NOTE_TEXT,
} from '../../src/adapter/ui/render/fence-asset-hydrate';
import { setWidgetPermissionGate } from '../../src/adapter/ui/render/widget-bridge';
import { WidgetPermissionGate } from '../../src/adapter/platform/widget-permission-grants';

const KEY = `ast-${'d'.repeat(64)}`;
let gate: WidgetPermissionGate;

beforeEach(() => {
  localStorage.clear();
  gate = new WidgetPermissionGate(localStorage);
  setWidgetPermissionGate(gate);
  document.body.textContent = '';
});
afterEach(() => setWidgetPermissionGate(null));

async function hydrate(md: string, env: { liveWidgets?: boolean; editPreview?: boolean }): Promise<HTMLElement> {
  const root = document.createElement('div');
  root.className = 'pkc-md-rendered';
  root.innerHTML = renderMarkdown(md, { liveWidgets: env.liveWidgets === true });
  document.body.append(root);
  await hydrateFenceHosts({
    hosts: [...root.querySelectorAll<HTMLElement>('[data-pkc-fence-asset-key]')],
    getBlob: async () => new Blob(['<p id="tool">tool</p>'], { type: 'text/html' }),
    texts: new Map(),
    env: { allowExternalImages: false, currentContainerId: 'c', ...env },
    stale: () => false,
  });
  return root;
}

const note = (root: HTMLElement): Element | null => root.querySelector('[data-pkc-field="widget-preview-note"]');

describe('編集プレビューの注記', () => {
  it('🔴 許可した権限のある添付 HTML は、編集プレビューで注記を出す', async () => {
    gate.set(KEY, 'external-scripts', true);
    const root = await hydrate(`\`\`\`html asset:${KEY}\n\`\`\`\n`, { editPreview: true });
    expect(note(root)?.textContent).toBe(WIDGET_PREVIEW_NOTE_TEXT);
    // 注記は枠の中(コードブロックの塊の先頭)
    expect(note(root)?.parentElement?.classList.contains('pkc-md-block')).toBe(true);
  });

  it('⚠ 権限を許していなければ出さない(既定で塞いでいるのは閲覧でも同じ)', async () => {
    const root = await hydrate(`\`\`\`html asset:${KEY}\n\`\`\`\n`, { editPreview: true });
    expect(note(root)).toBeNull();
  });

  it('⚠ 閲覧画面(保存つきの器)・埋め込み(編集プレビューでない面)には出さない', async () => {
    gate.set(KEY, 'network', true);
    expect(note(await hydrate(`\`\`\`html asset:${KEY}\n\`\`\`\n`, { liveWidgets: true, editPreview: true }))).toBeNull();
    expect(note(await hydrate(`\`\`\`html asset:${KEY}\n\`\`\`\n`, {}))).toBeNull();
  });

  it('⚠ HTML でない添付(csv)には出さない', async () => {
    gate.set(KEY, 'network', true);
    expect(note(await hydrate(`\`\`\`csv asset:${KEY}\n\`\`\`\n`, { editPreview: true }))).toBeNull();
  });
});
