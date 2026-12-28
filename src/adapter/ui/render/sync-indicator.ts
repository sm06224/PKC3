/**
 * 🔴 **常時見える同期の LED と、その詳細のポップオーバー**(#2160 段 1)。
 *
 * ## 何がどこに出るか
 *
 * - **LED**: 左端の縦のバーの「メッセージ」のすぐ上(`collection-bar.ts` が登記。畳んだ縁にも残る)と、スマホ幅の上のバー
 *   (`shell.ts` の `phone-sync`。「メッセージ」の隣)。どれも `data-pkc-field="sync-indicator"`。
 *   状態は `data-pkc-sync-tone`(`ok` / `running` / `pending` / `error` / `off`)。🔴 色だけで伝えない ── 説明(`aria-label` / `title`)に
 *   必ず状態の言葉を入れ、形(オフ = 中抜き / エラー = 二重の縁 / 確認待ち = 件数のバッジ)でも見分けられるようにする。
 * - **ポップオーバー**(`popover="manual"`): 状態の 1 行・接続先・注意・保管先の内訳・直近の同期(3 件)・「今すぐ同期」「同期の設定を開く」。
 *   開き方はクリック(タップ)だけ。もう一度押す / × / Esc / 外を押すと閉じる。メッセージの簡易履歴とは同時に開かない(`pkc-popover-open`)。
 *
 * ⚠ 状態の判断は `syncIndicatorState`(features)1 本。ここは描くだけ。字は `textContent` だけで入れる。
 * 🔴 **段 2(#2160)── 系統ごとに 2 つ**: AI ピア連携(通常の同期とは別の置き場)を使っている間だけ、通常の LED の隣に
 *   2 つ目の LED(`data-pkc-field="sync-indicator-ai"`・`data-pkc-sync-channel="ai"`)を出す。形は菱形(通常は丸)、説明は「AI 連携: …」。
 *   ポップオーバーは 1 つを共有し、開いた LED の系統の中身を描く(`data-pkc-sync-channel` を写す ── 中のボタンがその系統へ届く)。
 */
import { computePopoverPlacement } from '@features/status/popover-placement';
import {
  formatSyncBreakdown,
  formatSyncHistoryLine,
  formatSyncStatusLine,
  syncIndicatorState,
  SYNC_INDICATOR_SUBJECT,
  type SyncIndicatorView,
  type SyncStatusInput,
} from '@features/sync/sync-visibility';
import type { SyncFolderView } from '@adapter/platform/sync-folder';
import { getTipTitle, setTipTitle } from './tooltip';
import { SYNC_AI_LABEL, SYNC_AI_SUBJECT } from '@features/sync/ai-channel';
import { SYNC_CHANNEL_ATTR, type SyncChannel } from './settings/sync-channel';

export const SYNC_INDICATOR_FIELD = 'sync-indicator';
/** 🔴 AI ピア連携の LED(#2160 段 2)。 */
export const SYNC_AI_INDICATOR_FIELD = 'sync-indicator-ai';
/** どちらの系統の LED にも当たる選び方。 */
export const ANY_SYNC_INDICATOR = `[data-pkc-field="${SYNC_INDICATOR_FIELD}"], [data-pkc-field="${SYNC_AI_INDICATOR_FIELD}"]`;
const fieldOf = (channel: SyncChannel): string => (channel === 'ai' ? SYNC_AI_INDICATOR_FIELD : SYNC_INDICATOR_FIELD);
export const SYNC_POPOVER_REGION = 'sync-popover';
/** ポップオーバーに出す直近の同期の件数。 */
export const SYNC_POPOVER_HISTORY_LIMIT = 3;
/** 🔴 ポップオーバーを開いたときに root へ送る合図(`detail` = 開いた物の名前)。同時に 2 つ開かないための排他。 */
export const POPOVER_OPEN_EVENT = 'pkc-popover-open';

export const SYNC_OFF_NOTE = '端末間の同期はオフです(設定でオンにすると、同期の相手・AI ピア・保管先の内訳が使えます)';
export const SYNC_NONE_NOTE = '差分ファイルを手で渡す使い方です。自動で同期するには、接続先(同期フォルダ・S3 互換・WebDAV)を選びます';
/**
 * 🔴 **同期がオンで接続先が無い時の LED の字**(#2389 / 外部レビュー Q-080)。⚠ 直す前は「オフ」と言っていた ── 設定は「オン」、
 *   知らせも「オンにしました」なのに逆を言い、入っていないと思わせた(差分ファイルの取り込みはできる)。輪の形と色は変えない。
 *   AI ピア連携は手で渡す使い方ではないので、別の字。
 */
export const SYNC_HAND_ONLY_LABEL = '手渡しのみ(差分ファイル)';
export const SYNC_AI_NO_PLACE_LABEL = '置き場なし';
export const SYNC_AI_OFF_NOTE = 'AI ピア連携はオフです(設定の「AI ピア連携」でオンにすると、AI と差分をやり取りできます)';
export const SYNC_AI_NONE_NOTE = 'AI ピア連携の置き場がまだありません(設定の「AI ピア連携」で同期フォルダ・WebDAV・S3 互換のどれかを選ぶと始まります)';

/** LED とポップオーバーが読む、いまの同期の姿。 */
export interface SyncIndicatorModel {
  readonly indicator: SyncIndicatorView;
  /** 状態の 1 行(接続しているときだけ。`formatSyncStatusLine`)。 */
  readonly statusLine: string;
  /** 接続先の名前(例: `S3 互換(bucket)`)。🔴 URL を出さない ── WebDAV は種類の名前だけ。 */
  readonly target: string | null;
  /** 止まっている理由・確認待ちの案内(`SyncFolderView.message`)。 */
  readonly message: string | null;
  /** オフ・未接続のときの案内(それ以外は `null`)。 */
  readonly offNote: string | null;
  readonly breakdown: string | null;
  /** 直近の同期(新しい順、最大 3 件)。 */
  readonly history: readonly string[];
  /** 「今すぐ同期」を出すか(接続していて、設定がオン)。 */
  readonly canSyncNow: boolean;
  readonly running: boolean;
  readonly pending: number;
  /** 🔴 系統(#2160 段 2)。 */
  readonly channel: SyncChannel;
  /** LED を出すか(通常は常に。AI ピア連携は、使っている(オン)か、まだ繋いでいる間だけ)。 */
  readonly visible: boolean;
  /** AI ピア連携の共有範囲の要約(通常の同期は `null`)。 */
  readonly scope: string | null;
}

export interface SyncIndicatorModelOptions {
  readonly channel?: SyncChannel;
  /** AI ピア連携の設定がオンか(LED を出すかを決める)。 */
  readonly enabled?: boolean;
  /** AI ピア連携の共有範囲の要約。 */
  readonly scopeSummary?: string | null;
}

const OFF_INPUT: SyncStatusInput = { phase: 'off', connected: false, needsPassphrase: false, keyringMissing: false, pending: 0, lastAt: null };

/** 接続先の名前。⚠ WebDAV の `folderName` は URL のホストとパスなので出さない。 */
function targetLabel(v: SyncFolderView): string | null {
  if (v.kind === 'folder') return v.folderName === null ? '同期フォルダ' : `同期フォルダ(${v.folderName})`;
  if (v.kind === 's3') return v.folderName === null ? 'S3 互換' : `S3 互換(${v.folderName})`;
  if (v.kind === 'webdav') return 'WebDAV';
  return null;
}

/**
 * 🔴 同期の姿から LED とポップオーバーのモデルを組む(判断は `syncIndicatorState` / `formatSyncStatusLine`)。
 * @param view `null` = 同期の実体がまだ無い(起動の途中)── オフとして描く
 */
export function buildSyncIndicatorModel(
  view: SyncFolderView | null,
  input: SyncStatusInput | null,
  quickAvailable: boolean,
  opts: SyncIndicatorModelOptions = {},
): SyncIndicatorModel {
  const channel = opts.channel ?? 'normal';
  const ai = channel === 'ai';
  const inp = input ?? OFF_INPUT;
  const base = ai ? syncIndicatorState(inp, SYNC_AI_SUBJECT) : syncIndicatorState(inp);
  const off = base.tone === 'off';
  // 🔴 オンで接続先が無い(#2389)── 「オフ」と言わない(下の `offNote` の「接続先がまだ無い」と同じ条件)
  const noTarget = off && view !== null && view.phase !== 'off' && view.phase !== 'unsupported';
  const indicator: SyncIndicatorView = noTarget
    ? (() => {
        const label = ai ? SYNC_AI_NO_PLACE_LABEL : SYNC_HAND_ONLY_LABEL;
        return { ...base, label, srText: `${ai ? SYNC_AI_SUBJECT : SYNC_INDICATOR_SUBJECT}: ${label}` };
      })()
    : base;
  // オフ(設定が切 / 未接続 / 非対応)のときだけ、何をすれば使えるかの案内を出す
  const offNote = !off
    ? null
    : view?.phase === 'unsupported'
      ? (view.message ?? (ai ? SYNC_AI_OFF_NOTE : SYNC_OFF_NOTE))
      : view !== null && view.phase !== 'off'
        ? ai
          ? SYNC_AI_NONE_NOTE
          : SYNC_NONE_NOTE
        : ai
          ? SYNC_AI_OFF_NOTE
          : SYNC_OFF_NOTE;
  const connected = !off && view !== null;
  return {
    channel,
    // 🔴 AI ピア連携を使っていない(オフ・未接続)間は、通常の LED だけ
    visible: !ai || opts.enabled === true || (view !== null && view.kind !== null),
    scope: ai ? (opts.scopeSummary ?? null) : null,
    indicator,
    statusLine: connected ? formatSyncStatusLine(inp) : '',
    target: connected ? targetLabel(view) : null,
    message: connected ? view.message : null,
    offNote,
    breakdown: connected
      ? formatSyncBreakdown(view.ownStats, view.remoteFiles, view.totalBytes, view.ownBytes, view.awaitingAssets ?? null, view.sharedBlobs ?? null)
      : null,
    history: connected ? view.history.slice(0, SYNC_POPOVER_HISTORY_LIMIT).map(formatSyncHistoryLine) : [],
    canSyncNow: connected && quickAvailable,
    running: indicator.tone === 'running',
    pending: inp.pending,
  };
}

/** LED のボタンを飾る(点・件数のバッジの器)。`collection-bar.ts` / `shell.ts`(スマホの上のバー)が使う。 */
export function decorateSyncIndicator(btn: HTMLElement, channel: SyncChannel = 'normal'): void {
  btn.setAttribute('data-pkc-field', fieldOf(channel));
  if (channel === 'ai') {
    btn.setAttribute(SYNC_CHANNEL_ATTR, 'ai');
    // 🔴 使い始めるまでは出さない(`paintSyncIndicators` が出し入れする)
    btn.hidden = true;
  }
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.setAttribute('aria-expanded', 'false');
  if (!btn.hasAttribute('data-pkc-sync-tone')) btn.setAttribute('data-pkc-sync-tone', 'off');
  const doc = btn.ownerDocument;
  if (btn.querySelector('[data-pkc-field="sync-led"]') === null) {
    const led = doc.createElement('span');
    led.setAttribute('data-pkc-field', 'sync-led');
    led.setAttribute('aria-hidden', 'true');
    btn.prepend(led);
  }
  if (btn.querySelector('[data-pkc-field="sync-badge"]') === null) {
    const badge = doc.createElement('span');
    badge.setAttribute('data-pkc-field', 'sync-badge');
    badge.setAttribute('aria-hidden', 'true');
    badge.hidden = true;
    btn.append(badge);
  }
  const first = channel === 'ai' ? syncIndicatorState(OFF_INPUT, SYNC_AI_SUBJECT) : syncIndicatorState(OFF_INPUT);
  if (!btn.hasAttribute('aria-label')) btn.setAttribute('aria-label', first.srText);
  if (btn.title === '') btn.title = first.srText;
}

/** LED のすべて(縦のバー・畳んだ縁・スマホの上のバー)へ、状態・件数・説明を当てる。 */
export function paintSyncIndicators(root: ParentNode, ind: SyncIndicatorView, channel: SyncChannel = 'normal', visible = true): void {
  for (const btn of Array.from(root.querySelectorAll<HTMLElement>(`[data-pkc-field="${fieldOf(channel)}"]`))) {
    if (btn.hidden !== !visible) btn.hidden = !visible;
    if (btn.getAttribute('data-pkc-sync-tone') !== ind.tone) btn.setAttribute('data-pkc-sync-tone', ind.tone);
    if (btn.getAttribute('aria-label') !== ind.srText) btn.setAttribute('aria-label', ind.srText);
    if (getTipTitle(btn) !== ind.srText) setTipTitle(btn, ind.srText);
    const badge = btn.querySelector<HTMLElement>('[data-pkc-field="sync-badge"]');
    if (badge !== null) {
      if (badge.textContent !== ind.badge) badge.textContent = ind.badge;
      const hide = ind.badge === '';
      if (badge.hidden !== hide) badge.hidden = hide;
    }
  }
}

function button(doc: Document, action: string, field: string, text: string, title: string): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.setAttribute('data-pkc-action', action);
  b.setAttribute('data-pkc-field', field);
  b.textContent = text;
  b.title = title;
  return b;
}

/** ポップオーバーの骨組みを 1 度だけ組む。⚠ 器は作り直さない(押している最中のボタンが消える)。 */
export function buildSyncPopover(doc: Document): HTMLElement {
  const pop = doc.createElement('div');
  pop.setAttribute('data-pkc-region', SYNC_POPOVER_REGION);
  pop.setAttribute('popover', 'manual');
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', '端末間の同期');
  pop.tabIndex = -1;
  pop.hidden = true;

  const head = doc.createElement('div');
  head.setAttribute('data-pkc-field', 'sync-popover-head');
  const title = doc.createElement('span');
  title.setAttribute('data-pkc-field', 'sync-popover-title');
  title.textContent = '端末間の同期';
  const close = doc.createElement('button');
  close.type = 'button';
  close.setAttribute('data-pkc-action', 'close-sync-popover');
  close.setAttribute('data-pkc-field', 'sync-popover-close');
  close.setAttribute('aria-label', '閉じる');
  close.title = '閉じる(Esc)';
  close.textContent = '×';
  head.append(title, close);

  const state = doc.createElement('p');
  state.setAttribute('data-pkc-field', 'sync-popover-state');
  const led = doc.createElement('span');
  led.setAttribute('data-pkc-field', 'sync-led');
  led.setAttribute('aria-hidden', 'true');
  const stateText = doc.createElement('span');
  stateText.setAttribute('data-pkc-field', 'sync-popover-state-text');
  state.append(led, stateText);

  const target = doc.createElement('p');
  target.setAttribute('data-pkc-field', 'sync-popover-target');
  const message = doc.createElement('p');
  message.setAttribute('data-pkc-field', 'sync-popover-message');
  const breakdown = doc.createElement('p');
  breakdown.setAttribute('data-pkc-field', 'sync-popover-breakdown');
  // 🔴 AI ピア連携の共有範囲(#2160 段 2。通常の同期では出さない)
  const scope = doc.createElement('p');
  scope.setAttribute('data-pkc-field', 'sync-popover-scope');
  scope.hidden = true;

  const histSec = doc.createElement('section');
  histSec.setAttribute('data-pkc-field', 'sync-popover-history');
  const histHead = doc.createElement('h3');
  histHead.textContent = '直近の同期';
  const histList = doc.createElement('ul');
  histList.setAttribute('data-pkc-field', 'sync-popover-history-list');
  histSec.append(histHead, histList);

  const acts = doc.createElement('div');
  acts.setAttribute('data-pkc-field', 'sync-popover-actions');
  const now = button(doc, 'sync-folder-now', 'sync-popover-now', '今すぐ同期', '端末間の同期を、いますぐ行います(確認待ちがあれば確認を出します)');
  const settings = button(doc, 'open-sync-settings', 'sync-popover-settings', '同期の設定を開く', 'システムの「端末間の同期」の節を開きます');
  acts.append(now, settings);

  pop.append(head, state, target, message, scope, breakdown, histSec, acts);
  return pop;
}

function setText(el: HTMLElement | null, text: string | null): void {
  if (el === null) return;
  const t = text ?? '';
  if (el.textContent !== t) el.textContent = t;
  const hide = t === '';
  if (el.hidden !== hide) el.hidden = hide;
}

/** ポップオーバーの中身を書く。⚠ 字は `textContent` だけ。 */
export function paintSyncPopover(pop: HTMLElement, model: SyncIndicatorModel): void {
  const doc = pop.ownerDocument;
  const q = (f: string): HTMLElement | null => pop.querySelector<HTMLElement>(`[data-pkc-field="${f}"]`);
  pop.setAttribute('data-pkc-sync-tone', model.indicator.tone);
  // 🔴 系統(#2160 段 2)── 中のボタン(今すぐ同期・設定を開く)が、開いた LED の系統へ届く
  const ai = model.channel === 'ai';
  if (ai) pop.setAttribute(SYNC_CHANNEL_ATTR, 'ai');
  else pop.removeAttribute(SYNC_CHANNEL_ATTR);
  const name = ai ? SYNC_AI_LABEL : '端末間の同期';
  if (pop.getAttribute('aria-label') !== name) pop.setAttribute('aria-label', name);
  setText(q('sync-popover-title'), name);
  setText(q('sync-popover-scope'), model.scope);
  setText(q('sync-popover-state-text'), model.offNote ?? (model.statusLine !== '' ? model.statusLine : model.indicator.srText));
  setText(q('sync-popover-target'), model.target === null ? null : `接続先: ${model.target}`);
  setText(q('sync-popover-message'), model.offNote === null ? model.message : null);
  setText(q('sync-popover-breakdown'), model.breakdown);
  const histSec = q('sync-popover-history');
  const histList = q('sync-popover-history-list');
  if (histSec !== null && histList !== null) {
    const key = model.history.join('\n');
    if (histList.getAttribute('data-pkc-shown') !== key) {
      histList.setAttribute('data-pkc-shown', key);
      histList.replaceChildren(
        ...model.history.map((t) => {
          const li = doc.createElement('li');
          li.textContent = t;
          return li;
        }),
      );
    }
    const hide = model.history.length === 0;
    if (histSec.hidden !== hide) histSec.hidden = hide;
  }
  const now = q('sync-popover-now') as HTMLButtonElement | null;
  if (now !== null) {
    const hide = !model.canSyncNow;
    if (now.hidden !== hide) now.hidden = hide;
    const disabled = hide || model.running;
    if (now.disabled !== disabled) now.disabled = disabled;
    const head = ai ? 'AI と今すぐ同期' : '今すぐ同期';
    const text = model.running ? '同期しています…' : model.pending > 0 ? `${head}(確認待ち ${String(model.pending)} 件)` : head;
    if (now.textContent !== text) now.textContent = text;
    const tip = ai ? 'AI ピア連携の置き場と、いますぐ同期します(確認待ちがあれば確認を出します)' : '端末間の同期を、いますぐ行います(確認待ちがあれば確認を出します)';
    if (now.title !== tip) now.title = tip;
  }
  const settings = q('sync-popover-settings') as HTMLButtonElement | null;
  if (settings !== null) {
    const text = ai ? 'AI 連携の設定を開く' : '同期の設定を開く';
    if (settings.textContent !== text) settings.textContent = text;
    const tip = ai ? 'システムの「AI ピア連携」の節を開きます' : 'システムの「端末間の同期」の節を開きます';
    if (settings.title !== tip) settings.title = tip;
  }
}

export interface SyncPopoverController {
  /** 系統ごとのモデル(`model.channel` で振り分ける)。 */
  setModel(model: SyncIndicatorModel): void;
  toggle(anchor: HTMLElement): void;
  close(returnFocus: boolean): void;
  isOpen(): boolean;
  dispose(): void;
}

const controllers = new WeakMap<HTMLElement, SyncPopoverController>();

/** その root に据えたポップオーバーの口(`binder.ts` の受け手が引く)。 */
export function syncPopoverController(root: HTMLElement): SyncPopoverController | null {
  return controllers.get(root) ?? null;
}

/** 🔴 ポップオーバーを開いたことを root へ知らせる(他のポップオーバーが閉じる)。 */
export function announcePopoverOpen(root: HTMLElement, name: string): void {
  const win = root.ownerDocument.defaultView;
  if (win === null) return;
  root.dispatchEvent(new win.CustomEvent(POPOVER_OPEN_EVENT, { detail: name }));
}

export function installSyncPopover(root: HTMLElement): SyncPopoverController {
  const doc = root.ownerDocument;
  const win = doc.defaultView as Window & typeof globalThis;
  const canPopover = typeof win.HTMLElement.prototype.showPopover === 'function';
  const popOf = (): HTMLElement | null => root.querySelector<HTMLElement>(`[data-pkc-region="${SYNC_POPOVER_REGION}"]`);
  const entries = (): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(ANY_SYNC_INDICATOR));

  // 🔴 系統ごとのモデル(#2160 段 2)。開いている間は、開いた LED の系統の物を描く
  const models: Record<SyncChannel, SyncIndicatorModel> = {
    normal: buildSyncIndicatorModel(null, null, false),
    ai: buildSyncIndicatorModel(null, null, false, { channel: 'ai' }),
  };
  const keys: Record<SyncChannel, string> = { normal: '', ai: '' };
  let openChannel: SyncChannel = 'normal';
  let model = models.normal;
  let anchor: HTMLElement | null = null;
  const isOpen = (): boolean => anchor !== null;

  const place = (): void => {
    const pop = popOf();
    if (pop === null || anchor === null) return;
    // 🔴 入口が見えていない(PC ↔ スマホ幅の切替で畳まれた)なら、(0,0) へ置かずに閉じる
    // ⚠ CSS で消えた入口も同じ(タブレットの上部のバーは同期を出さない ── スマホ幅で開いたまま広げたとき)
    const gone = anchor.ownerDocument.defaultView?.getComputedStyle(anchor).display === 'none';
    if (!anchor.isConnected || anchor.closest('[hidden]') !== null || gone) {
      close(false);
      return;
    }
    const a = anchor.getBoundingClientRect();
    pop.style.left = '0px';
    pop.style.top = '0px';
    pop.style.visibility = 'hidden';
    const r = pop.getBoundingClientRect();
    const p = computePopoverPlacement({
      anchor: a,
      size: { width: r.width, height: r.height },
      viewport: { width: win.innerWidth, height: win.innerHeight },
    });
    pop.style.left = `${String(Math.round(p.x))}px`;
    pop.style.top = `${String(Math.round(p.y))}px`;
    pop.setAttribute('data-pkc-side', p.side);
    pop.style.visibility = '';
  };

  const paintPop = (): void => {
    const pop = popOf();
    if (pop === null) return;
    paintSyncPopover(pop, model);
    place();
  };

  const open = (target: HTMLElement): void => {
    const pop = popOf();
    if (pop === null) return;
    // 🔴 メッセージの簡易履歴を閉じる(同時に 2 つ開かない)
    announcePopoverOpen(root, 'sync');
    anchor = target;
    openChannel = target.getAttribute(SYNC_CHANNEL_ATTR) === 'ai' ? 'ai' : 'normal';
    model = models[openChannel];
    pop.hidden = false;
    if (canPopover) {
      try {
        if (!pop.matches(':popover-open')) pop.showPopover();
      } catch {
        /* 接続前など。fixed のまま出す */
      }
    }
    for (const e of entries()) e.setAttribute('aria-expanded', e === target ? 'true' : 'false');
    paintPop();
    pop.focus({ preventScroll: true });
  };

  const close = (returnFocus: boolean): void => {
    const pop = popOf();
    const was = anchor;
    anchor = null;
    if (pop !== null) {
      if (canPopover) {
        try {
          if (pop.matches(':popover-open')) pop.hidePopover();
        } catch {
          /* 閉じていた */
        }
      }
      pop.hidden = true;
    }
    for (const e of entries()) e.setAttribute('aria-expanded', 'false');
    if (returnFocus && was !== null && was.isConnected) was.focus({ preventScroll: true });
  };

  const insidePop = (t: EventTarget | null): boolean => {
    const pop = popOf();
    return pop !== null && t instanceof win.Node && pop.contains(t);
  };
  const isEntry = (t: EventTarget | null): boolean =>
    t instanceof win.Element && t.closest(ANY_SYNC_INDICATOR) !== null;

  const onDown = (ev: Event): void => {
    if (!isOpen() || insidePop(ev.target) || isEntry(ev.target)) return;
    close(false);
  };
  const onKey = (ev: Event): void => {
    const k = ev as KeyboardEvent;
    if (k.key !== 'Escape' || !isOpen()) return;
    // 🔴 Esc は背後のノート選択解除などへ伝えない(native の dialog が保証していた性質)
    k.preventDefault();
    k.stopImmediatePropagation();
    close(true);
  };
  const onPopClick = (ev: Event): void => {
    const t = ev.target;
    if (!(t instanceof win.Element) || !insidePop(t)) return;
    const act = t.closest('[data-pkc-action]')?.getAttribute('data-pkc-action');
    if (act === undefined || act === 'close-sync-popover') return;
    // 🔴 設定へ進む・確認のダイアログが出る(確認待ちあり)ときは役目を終える(開いた先を覆わない)。
    //   確認待ちの無い「今すぐ同期」は開いたままにして、同期中 → 正常の移り変わりをその場で見せる
    if (act === 'sync-folder-now' && model.pending === 0) return;
    close(false);
  };
  const onOtherOpen = (ev: Event): void => {
    if ((ev as CustomEvent<string>).detail !== 'sync' && isOpen()) close(false);
  };

  root.addEventListener('click', onPopClick);
  root.addEventListener(POPOVER_OPEN_EVENT, onOtherOpen);
  doc.addEventListener('pointerdown', onDown, true);
  doc.addEventListener('keydown', onKey, true);

  const ctrl: SyncPopoverController = {
    setModel(next) {
      // 🔴 同じ姿なら何もしない(state の変化のたびに描き直さない)
      const ch = next.channel;
      const key = JSON.stringify(next);
      if (key === keys[ch]) return;
      keys[ch] = key;
      models[ch] = next;
      paintSyncIndicators(root, next.indicator, ch, next.visible);
      if (!isOpen() || openChannel !== ch) return;
      model = next;
      // 🔴 AI ピア連携をやめて LED が消えたら、詳細も閉じる(消えた LED を指したまま残さない)
      if (!next.visible) {
        close(false);
        return;
      }
      paintPop();
    },
    toggle(target) {
      if (isOpen() && anchor === target) {
        close(true);
        return;
      }
      open(target);
    },
    close,
    isOpen,
    dispose() {
      root.removeEventListener('click', onPopClick);
      root.removeEventListener(POPOVER_OPEN_EVENT, onOtherOpen);
      doc.removeEventListener('pointerdown', onDown, true);
      doc.removeEventListener('keydown', onKey, true);
      controllers.delete(root);
    },
  };
  controllers.get(root)?.dispose();
  controllers.set(root, ctrl);
  return ctrl;
}
