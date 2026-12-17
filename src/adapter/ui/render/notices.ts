/**
 * 複数件の注意を**全部**見せる面(P6c review H-2)。
 *
 * ⚠ これが無かった間、`notify` の 1 行に `notes[0]` だけを載せていたため
 * **2 件目以降はどこにも出力されていなかった**(console にも state にも残らない)。
 * 段②までは注意が 1〜2 件だったので実害が出ていなかっただけで、段④ で件数が
 * 内側 bundle 数に比例した瞬間に効く ── 「欠損は必ず warning で可視化する」の
 * 出口が塞がっていた。
 *
 * user が閉じるまで残す(status footer は次の操作で上書きされて消えるので、
 * 「取り込んだ後に読み返す」ができない)。
 */
import type { NoticeAction } from '../actions/import-undo';

export function showNotices(
  region: HTMLElement,
  title: string,
  notes: readonly string[],
  action: NoticeAction | null = null,
  /** 頭に並べる、もう一つ以上の操作(例: 競合のノートを一覧する)。 */
  extraActions: readonly NoticeAction[] = [],
): void {
  region.textContent = '';
  region.removeAttribute(JOB_PANEL_ATTR);
  region.removeAttribute('data-pkc-notices-expanded');
  /**
   * ⚠ **操作が在るときは、注意が 0 件でも出す**(#535 ②)── 取り込みの戻り道は
   *   「注意が出たときだけ在る」ものではない。⚠ 逆に**どちらも無ければ出さない**
   *   (空の箱を置かない)。
   */
  if (notes.length === 0 && action === null && extraActions.length === 0) {
    region.hidden = true;
    return;
  }

  const head = document.createElement('div');
  head.setAttribute('data-pkc-field', 'notices-title');
  // ⚠ 件数は**注意の数** ── 0 件のときに「(0 件)」と出さない
  head.textContent = notes.length > 0 ? `${title}(${notes.length} 件)` : title;

  if (action !== null) {
    const act = document.createElement('button');
    act.type = 'button';
    act.setAttribute('data-pkc-action', action.action);
    act.setAttribute('data-pkc-field', 'notices-action');
    act.title = action.title;
    act.textContent = action.label;
    head.append(act);
  }

  for (const x of extraActions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-pkc-action', x.action);
    btn.setAttribute('data-pkc-field', 'notices-action');
    btn.title = x.title;
    btn.textContent = x.label;
    head.append(btn);
  }

  const list = document.createElement('ul');
  list.id = NOTICES_LIST_ID;
  for (const n of notes) {
    const li = document.createElement('li');
    li.setAttribute('data-pkc-notice', '');
    li.textContent = n;
    list.append(li);
  }

  /**
   * 🔴 **件数が多いときは 1 行のバーで出す**(#2216 の 8。実機の評価「お知らせと取り込み結果のバーが積み重なり、追記欄を押し上げる」)。
   * ⚠ 一覧は 30vh まで伸びるので、お知らせのバーと重なると本文の領域を大きく削る ──
   *   お知らせ(#2159 §7)と同じく、見出しの行(件数・操作・閉じる)だけを既定で出し、中身は「詳しく見る」で開く。
   * 🔑 2 件までは開いたまま出し、開閉のボタンも置かない(1〜2 行なら畳んでも高さが変わらず、押す手間だけが増える)。
   */
  if (notes.length > NOTICES_OPEN_MAX) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.setAttribute('data-pkc-action', 'toggle-notices');
    toggle.setAttribute('data-pkc-field', 'notices-toggle');
    toggle.setAttribute('aria-controls', NOTICES_LIST_ID);
    head.append(toggle);
    setNoticesExpanded(region, toggle, list, false);
  }

  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('data-pkc-action', 'dismiss-notices');
  close.textContent = '結果の欄を閉じる';
  // ⚠ **閉じるは最後** ── 押し慣れた場所(いちばん右)を動かさない
  head.append(close);

  region.append(head, list);
  region.hidden = false;
}

/** 結果の一覧を開いたまま出す上限(これを超えたら 1 行のバーで出す)。 */
export const NOTICES_OPEN_MAX = 2;
const NOTICES_LIST_ID = 'pkc-notices-list';

function setNoticesExpanded(region: HTMLElement, toggle: HTMLElement, list: HTMLElement, open: boolean): void {
  list.hidden = !open;
  region.setAttribute('data-pkc-notices-expanded', open ? 'true' : 'false');
  toggle.textContent = open ? 'たたむ' : '詳しく見る';
  toggle.title = open ? '結果の一覧をたたみます' : '結果の一覧を開きます';
  toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
}

/** 結果の一覧を開く / たたむ(`toggle-notices` の受け口)。欄が無い・一覧が無いときは何もしない。 */
export function toggleNoticesList(region: HTMLElement | null): void {
  if (region === null) return;
  const toggle = region.querySelector<HTMLElement>('[data-pkc-field="notices-toggle"]');
  const list = region.querySelector<HTMLElement>('ul');
  if (toggle === null || list === null) return;
  setNoticesExpanded(region, toggle, list, list.hidden !== false);
}

/** 閉じる(次の取込で再び出る)。 */
export function clearNotices(region: HTMLElement): void {
  region.textContent = '';
  region.removeAttribute(JOB_PANEL_ATTR);
  region.removeAttribute('data-pkc-notices-expanded');
  region.hidden = true;
}

/** この欄がいま「やめる」ボタンつきの途中経過の欄か(結果の欄と見分ける印)。 */
const JOB_PANEL_ATTR = 'data-pkc-job-panel';

/**
 * 🔴 **途中でやめられる仕事の欄**(台帳 #1852 束 F2 / 依頼 253)── 結果の欄(`showNotices`)と同じ場所・同じ見た目で、
 * 題と「やめる」ボタンだけを出す。`cancel` が `null` ならボタンなし(やめている最中)。⚠ 閉じるボタンは置かない(仕事が終われば消える)。
 * 押し所は `data-pkc-action="cancel-job"`(受け口は binder)。
 */
export function showJobPanel(
  region: HTMLElement,
  panel: { title: string; cancel: string | null; hint: string },
): void {
  region.textContent = '';
  region.removeAttribute('data-pkc-notices-expanded');
  const head = document.createElement('div');
  head.setAttribute('data-pkc-field', 'notices-title');
  head.textContent = panel.title;
  if (panel.cancel !== null) {
    const act = document.createElement('button');
    act.type = 'button';
    act.setAttribute('data-pkc-action', 'cancel-job');
    act.setAttribute('data-pkc-field', 'notices-action');
    act.title = panel.hint;
    act.textContent = panel.cancel;
    head.append(act);
  }
  region.append(head);
  region.setAttribute(JOB_PANEL_ATTR, '');
  region.hidden = false;
}

/** 途中の欄を片づける。⚠ 結果の欄(もう `showNotices` で置き換わっている)は消さない。 */
export function hideJobPanel(region: HTMLElement): void {
  if (!region.hasAttribute(JOB_PANEL_ATTR)) return;
  clearNotices(region);
}
