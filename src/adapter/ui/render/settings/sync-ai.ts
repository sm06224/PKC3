/**
 * 🔴 **AI ピア連携**(#2160 段 2)── 「端末間の同期」とは別の、AI と差分をやり取りする 2 系統目の節。
 *
 * - 置き場(同期フォルダ / WebDAV / S3 互換)・暗号化(既定はオフ)・共有範囲・直近の同期を、通常の同期とは別に持つ。
 * - 🔴 **通常の同期がオフでも見えて操作できる**(AI だけ使う人がいる)。
 * - 🔴 共有範囲の既定は「選んだフォルダ・ノートだけ・0 件」── 選ぶまでは何も書き出さない。
 * - 🔴 「AI 連携をやめる」で、通常の同期・ノートに触れずにすぐ外せる(片道にしない)。
 *
 * ⚠ 置き場の 3 つの欄は、通常の同期と同じ組み立て(`createSync*Section`)を系統 `ai` で呼んで入れ子にする
 *   (欄の名前は `settings-sync-ai-*` / `sync-ai-e2e` で分ける ── 通常の同期の欄と取り違えない)。
 * ⚠ 置き場の欄は `dt` / `dd` の対ではなく、この節の中の小見出しつきの箱にする(設定の検索で「AI ピア」と打ったとき、
 *   節がまるごと残るように ── 入れ子の `dl` にすると、小見出しの行だけが隠れる)。
 */
import type { AppState } from '@adapter/state/app-state';
import {
  aiShareSummary,
  SYNC_AI_ENABLED_LABEL,
  SYNC_AI_LABEL,
  SYNC_AI_STOP_LABEL,
  type AiShareScope,
} from '@features/sync/ai-channel';
import type { SyncFolderViewSource } from '../sync-folder-view';
import type { SyncEnabledStore } from '../sync-enabled';
import type { SyncAiScopeStore } from '../sync-ai-scope-store';
import type { SettingsSection } from './section';
import { buildSettingsNote } from './note';
import { createSyncFolderSection } from './sync-folder';
import { createSyncWebDavSection } from './sync-webdav';
import { createSyncS3Section, type SyncS3Env } from './sync-s3';
import { SYNC_CHANNEL_ATTR, type SyncChannelUi } from './sync-channel';

export const SYNC_AI_REGION = 'settings-sync-ai';
/** 置き場の欄の「使えない」ときの字(AI ピア連携のチェックを指す)。 */
export const SYNC_AI_OFF_TEXT = `「${SYNC_AI_ENABLED_LABEL}」をオンにすると使えます`;
/** 範囲の選び方の字。 */
export const SYNC_AI_SCOPE_LABELS = {
  selected: '選んだフォルダ・ノートだけ(初期は 0 件)',
  all: 'すべてのノート',
} as const;
/** 選び方の案内(右クリックのメニューの字と揃える)。 */
export const SYNC_AI_SHARE_HINT = 'ノートやフォルダを右クリックして「AI ピア連携に含める」を選ぶと、ここに並びます(フォルダは中のノートも含みます)。';

const NOTES: readonly string[] = [
  'AI(Claude などのツール)と、端末間の同期とは別の置き場で差分をやり取りします。端末間の同期がオフでも使えます。',
  '置き場は端末間の同期と同じ場所にはできません(同じ場所を選ぶと、保存する前にエラーにします)。暗号化は既定でオフです(AI が読めるように)。',
  'AI から届いた変更は、取り込む前に毎回確認します(相手の名前は相手が名乗った名前です)。',
];

const placeNotes = (where: string): string[] => [`AI ピア連携の置き場として${where}を使います。端末間の同期の置き場とは別の場所を選んでください。`];

function button(action: string, label: string, title: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('data-pkc-action', action);
  b.textContent = label;
  b.title = title;
  return b;
}

/** 置き場の 1 つ(`dt` / `dd`)を、小見出しつきの箱へ組み替える(`dd` の属性・中身はそのまま)。 */
function asBlock(nodes: Node[]): HTMLElement {
  const box = document.createElement('div');
  box.setAttribute('data-pkc-field', 'sync-ai-place');
  for (const n of nodes) {
    if (n instanceof HTMLElement && n.tagName === 'DT') {
      const head = document.createElement('p');
      head.setAttribute('data-pkc-field', 'sync-ai-place-head');
      head.textContent = `置き場: ${n.textContent ?? ''}`;
      box.append(head);
    } else if (n instanceof HTMLElement && n.tagName === 'DD') {
      const inner = document.createElement('div');
      for (const a of Array.from(n.attributes)) inner.setAttribute(a.name, a.value);
      inner.append(...Array.from(n.childNodes));
      box.append(inner);
    } else box.append(n);
  }
  return box;
}

/** いまの状態の 1 行(設定の上の段)。 */
export function syncAiStatusText(on: boolean, v: ReturnType<SyncFolderViewSource['view']>): string {
  if (!on) return 'オフ(AI と差分をやり取りしていません)';
  if (v === null || v.kind === null || v.folderName === null) return 'オン・置き場をまだ選んでいません(下の同期フォルダ・WebDAV・S3 互換のどれかを選んでください)';
  const kind = v.kind === 'folder' ? '同期フォルダ' : v.kind === 'webdav' ? 'WebDAV' : 'S3 互換';
  const state = v.phase === 'running' ? '同期しています…' : v.lastAt !== null ? `最終同期 ${v.lastAt}` : '同期を待っています';
  const pending = v.pending > 0 ? `・確認待ち ${String(v.pending)} 件` : '';
  // ⚠ WebDAV の名前は URL のホストとパスなので出さない(LED の詳細の接続先と同じ扱い)
  const where = v.kind === 'webdav' ? kind : `${kind}「${v.folderName}」`;
  return `オン・${where}: ${state}${pending}`;
}

export function createSyncAiSection(
  region: HTMLElement,
  view: SyncFolderViewSource,
  enabled: SyncEnabledStore,
  scope: SyncAiScopeStore,
  env?: SyncS3Env,
): SettingsSection {
  const ui = (where: string): SyncChannelUi => ({ channel: 'ai', offText: SYNC_AI_OFF_TEXT, notes: placeNotes(where) });
  const places: SettingsSection[] = [
    createSyncFolderSection(region, view, enabled, ui('クラウドドライブのフォルダ')),
    createSyncWebDavSection(region, view, enabled, env, ui(' WebDAV のフォルダ')),
    createSyncS3Section(region, view, enabled, env, ui(' S3 互換の保管先')),
  ];
  return {
    id: 'sync-ai',
    group: 'persist',
    build(): Node[] {
      const dt = document.createElement('dt');
      dt.textContent = SYNC_AI_LABEL;
      const dd = document.createElement('dd');
      dd.setAttribute('data-pkc-region', SYNC_AI_REGION);
      dd.setAttribute(SYNC_CHANNEL_ATTR, 'ai');
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('data-pkc-action', 'set-sync-ai-enabled');
      box.setAttribute('data-pkc-field', 'sync-ai-enabled');
      label.append(box, document.createTextNode(` ${SYNC_AI_ENABLED_LABEL}(端末間の同期とは別の置き場で、AI と差分をやり取りする)`));
      label.title = 'オンにすると、下で選ぶ置き場を通して AI(AI ピア)と差分をやり取りします。端末間の同期の置き場・暗号化キーには触れません';
      const status = document.createElement('p');
      status.setAttribute('data-pkc-field', 'sync-ai-status');
      // ── 共有範囲
      const scopeBox = document.createElement('div');
      scopeBox.setAttribute('data-pkc-region', 'sync-ai-scope');
      const modeLabel = document.createElement('label');
      modeLabel.textContent = 'AI へ渡す範囲 ';
      const select = document.createElement('select');
      select.setAttribute('data-pkc-action', 'set-sync-ai-scope-mode');
      select.setAttribute('data-pkc-field', 'sync-ai-scope-mode');
      select.title = 'AI ピア連携の置き場へ書き出すノートの範囲です(端末間の同期の範囲とは別)';
      for (const [value, text] of Object.entries(SYNC_AI_SCOPE_LABELS)) {
        const o = document.createElement('option');
        o.value = value;
        o.textContent = text;
        select.append(o);
      }
      modeLabel.append(select);
      const summary = document.createElement('p');
      summary.setAttribute('data-pkc-field', 'sync-ai-scope-summary');
      const list = document.createElement('ul');
      list.setAttribute('data-pkc-field', 'sync-ai-scope-list');
      const clear = button('clear-sync-ai-scope', '選んだ物をすべて外す', 'AI ピア連携に含めたノート・フォルダを、すべて外します(ノート自体は消えません)');
      scopeBox.append(modeLabel, summary, list, clear, buildSettingsNote(SYNC_AI_SHARE_HINT));
      // ── やめる
      const stop = button(
        'stop-sync-ai',
        SYNC_AI_STOP_LABEL,
        'この端末で AI ピア連携をやめます(置き場の接続を外し、AI との同期を止めます)。端末間の同期とノートには何も起きません。共有範囲の選択は残ります',
      );
      const notes = NOTES.map((t) => buildSettingsNote(t));
      dd.append(label, status, scopeBox, stop, ...notes);
      for (const p of places) {
        const built = p.build();
        dd.append(asBlock(Array.isArray(built) ? built : [built]));
      }
      return [dt, dd];
    },
    sync(state: AppState): void {
      const dd = region.querySelector<HTMLElement>(`[data-pkc-region="${SYNC_AI_REGION}"]`);
      if (dd === null) return;
      const on = enabled.enabled();
      const v = view.view();
      const box = dd.querySelector<HTMLInputElement>('[data-pkc-field="sync-ai-enabled"]');
      if (box !== null && box.checked !== on) box.checked = on;
      const status = dd.querySelector<HTMLElement>('[data-pkc-field="sync-ai-status"]');
      const st = syncAiStatusText(on, v);
      if (status !== null && status.textContent !== st) status.textContent = st;
      syncScope(dd, scope.scope(), state);
      const stop = dd.querySelector<HTMLButtonElement>('[data-pkc-action="stop-sync-ai"]');
      const connected = v !== null && v.kind !== null;
      if (stop !== null) stop.hidden = !(on || connected);
      for (const p of places) p.sync(state);
    },
  };
}

/** 共有範囲を映す(選んだ物の一覧は題名つき・外すボタンつき)。⚠ 字は `textContent` だけ。 */
function syncScope(dd: HTMLElement, s: AiShareScope, state: AppState): void {
  const select = dd.querySelector<HTMLSelectElement>('[data-pkc-field="sync-ai-scope-mode"]');
  if (select !== null && select.value !== s.mode) select.value = s.mode;
  const live = s.lids.filter((l) => state.entryMetas.has(l));
  const summary = dd.querySelector<HTMLElement>('[data-pkc-field="sync-ai-scope-summary"]');
  const text = aiShareSummary(s, live.length);
  if (summary !== null && summary.textContent !== text) summary.textContent = text;
  const list = dd.querySelector<HTMLElement>('[data-pkc-field="sync-ai-scope-list"]');
  const selected = s.mode === 'selected';
  if (list !== null) {
    const key = selected ? live.map((l) => `${l}\u0000${state.entryMetas.get(l)?.title ?? ''}`).join('\u0001') : '';
    if (list.getAttribute('data-pkc-key') !== key) {
      list.setAttribute('data-pkc-key', key);
      const items: HTMLElement[] = [];
      if (selected) {
        for (const lid of live) {
          const li = document.createElement('li');
          const name = document.createElement('span');
          name.textContent = state.entryMetas.get(lid)?.title || '(無題)';
          const rm = document.createElement('button');
          rm.type = 'button';
          rm.setAttribute('data-pkc-action', 'sync-ai-unshare-entry');
          rm.textContent = '外す';
          rm.title = 'このノート(フォルダ)を AI ピア連携から外します(ノートは消えません)';
          rm.setAttribute('data-pkc-lid', lid);
          li.append(name, document.createTextNode(' '), rm);
          items.push(li);
        }
      }
      list.replaceChildren(...items);
    }
    list.hidden = !selected || live.length === 0;
  }
  const clear = dd.querySelector<HTMLButtonElement>('[data-pkc-action="clear-sync-ai-scope"]');
  if (clear !== null) {
    clear.hidden = !selected;
    clear.disabled = s.lids.length === 0;
  }
}
