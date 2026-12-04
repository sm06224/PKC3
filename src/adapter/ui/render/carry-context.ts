/**
 * 🔴 **引き継いだ項目の滞留バッジと「関連するタスク」のポップオーバー**(#2153 段 1)。
 *
 * - **滞留バッジ**: 閲覧画面のチェック項目のうち、起点の添え(`(起点: [2026-12-01](entry:…)・3回目)`)を持つ行に
 *   `7日滞留 (3回目)` の小さなボタンを添える。3〜6 日は注意の色、7 日以上は強い注意の色。色だけでなく字と
 *   `title` / `aria-label` で伝える。完了(`[x]`)にした項目は警告の色を外す(`done`)。
 *   ⚠ 読むのは**原文の行**(チェックの印の `data-pkc-task-line`)── 描かれた字から添えを読み直さない。
 *   ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わるとバッジが消えるため。同じ姿のバッジは作り直さない。
 * - **ポップオーバー**(`popover="manual"`): バッジを押すと開く。このノートの同じ見出し・同じ親の項目と、
 *   起点のノートの同じ見出しの項目(引き継ぎ済みを含む)を進捗つきで並べ、「起点ノートを開く」で移る。
 *   もう一度押す / × / Esc / 外を押すと閉じる。メッセージ・同期のポップオーバーとは同時に開かない(`pkc-popover-open`)。
 *
 * ⚠ 字は全部 `textContent`(本文の字を HTML として読まない)。
 */
import { computePopoverPlacement } from '@features/status/popover-placement';
import { carryOverBadge, carryOverBaseDate, parseCarryOverOrigin } from '@features/schedule/carry-over';
import { ORIGIN_MISSING_NOTE, type CarryContextModel, type RelatedGroup } from '@features/schedule/carry-context';
import { announcePopoverOpen, POPOVER_OPEN_EVENT } from './sync-indicator';
import { formatTimeSpan } from '@features/schedule/schedule-date';
import { taskLineSchedule } from '@features/schedule/task-schedule';
import { iconSpan } from './icons';
import { lidOfNode } from '@adapter/ui/actions/lid-of-node';

export const CARRY_BADGE_ATTR = 'data-pkc-carry-badge';
export const CARRY_LEVEL_ATTR = 'data-pkc-carry-level';
export const CARRY_LID_ATTR = 'data-pkc-carry-lid';
export const CARRY_POPOVER_REGION = 'carry-context';

/**
 * 🔴 本文の器(`host`)のチェック項目へ滞留バッジを当てる。`body` は描いた原文、`title` は開いているノートの題名。
 */
export function syncCarryBadges(host: HTMLElement, body: string, title: string, lid: string, now: Date): void {
  const doc = host.ownerDocument;
  const lines = body.split('\n');
  const base = carryOverBaseDate(title, now);
  const keep = new Set<Element>();
  if (body.includes('(起点: ')) {
    for (const box of Array.from(host.querySelectorAll<HTMLInputElement>('input.pkc-task-checkbox[data-pkc-task-line]'))) {
      const n = Number(box.getAttribute('data-pkc-task-line'));
      const raw = Number.isInteger(n) ? lines[n] : undefined;
      if (raw === undefined) continue;
      const origin = parseCarryOverOrigin(raw);
      if (origin === null) continue;
      const done = /\[[xX]\]/.test(raw.slice(0, raw.indexOf(']') + 1));
      const b = carryOverBadge(origin, base, done);
      const box0 = box.parentElement;
      if (box0 === null) continue;
      const key = `${String(n)}|${lid}|${b.text}|${b.level}|${b.label}`;
      let el = Array.from(box0.children).find(
        (c) => c.hasAttribute(CARRY_BADGE_ATTR) && c.getAttribute('data-pkc-carry-key') === key,
      ) as HTMLButtonElement | undefined;
      if (el === undefined) {
        for (const old of Array.from(box0.children)) if (old.hasAttribute(CARRY_BADGE_ATTR)) old.remove();
        el = doc.createElement('button');
        el.type = 'button';
        el.setAttribute(CARRY_BADGE_ATTR, '');
        el.setAttribute('data-pkc-carry-key', key);
        el.setAttribute('data-pkc-action', 'toggle-carry-context');
        el.setAttribute('data-pkc-task-line', String(n));
        el.setAttribute(CARRY_LID_ATTR, lid);
        el.setAttribute(CARRY_LEVEL_ATTR, b.level);
        el.setAttribute('aria-haspopup', 'dialog');
        el.setAttribute('aria-expanded', 'false');
        el.textContent = b.text;
        el.title = b.label;
        el.setAttribute('aria-label', b.label);
        // 入れ子のリストの前(項目の 1 行目の末尾)に置く
        const nested = Array.from(box0.children).find((c) => c.tagName === 'UL' || c.tagName === 'OL');
        if (nested === undefined) box0.append(el);
        else box0.insertBefore(el, nested);
      }
      keep.add(el);
    }
  }
  for (const old of Array.from(host.querySelectorAll(`[${CARRY_BADGE_ATTR}]`))) if (!keep.has(old)) old.remove();
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, field: string, text?: string): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  e.setAttribute('data-pkc-field', field);
  if (text !== undefined) e.textContent = text;
  return e;
}

function progressText(g: RelatedGroup): string {
  const carried = g.carried > 0 ? `・引き継ぎ済み ${String(g.carried)}` : '';
  return `完了 ${String(g.done)} / 合計 ${String(g.total)}${carried}`;
}

function groupList(doc: Document, g: RelatedGroup, field: string): HTMLElement {
  const ul = el(doc, 'ul', field);
  for (const t of g.items) {
    const li = el(doc, 'li', 'carry-context-item');
    li.setAttribute('data-pkc-carry-state', t.done ? 'done' : t.carried ? 'carried' : 'open');
    if (t.self) li.setAttribute('data-pkc-carry-self', '');
    li.style.setProperty('--carry-depth', String(Math.min(t.depth, 6)));
    const mark = el(doc, 'span', 'carry-context-mark', t.done ? '☑' : t.carried ? '→' : '☐');
    mark.setAttribute('aria-hidden', 'true');
    const state = t.done ? '完了' : t.carried ? '引き継ぎ済み' : '未完了';
    const text = el(doc, 'span', 'carry-context-text', t.text);
    const sr = el(doc, 'span', 'carry-context-state', `(${state})`);
    li.append(mark, text, sr);
    ul.append(li);
  }
  return ul;
}

/** ポップオーバーの中身を描く(⚠ 字は全部 `textContent`)。 */
export function paintCarryContext(pop: HTMLElement, model: CarryContextModel): void {
  const doc = pop.ownerDocument;
  pop.textContent = '';
  const head = el(doc, 'div', 'carry-context-head');
  const title = el(doc, 'span', 'carry-context-title', '関連するタスク');
  title.id = 'pkc-carry-context-title';
  const close = el(doc, 'button', 'carry-context-close', '×');
  close.type = 'button';
  close.setAttribute('data-pkc-action', 'close-carry-context');
  close.title = '閉じる(Esc)';
  close.setAttribute('aria-label', '関連するタスクを閉じる');
  head.append(title, close);
  pop.append(head);
  pop.append(el(doc, 'p', 'carry-context-task', model.task));
  if (model.badge !== null) {
    const b = el(doc, 'p', 'carry-context-age', model.badge.label.replace(/。押すと.*$/, ''));
    b.setAttribute(CARRY_LEVEL_ATTR, model.badge.level);
    pop.append(b);
  }

  // 🔴 日時を決める / 変える(#2153 段 2)── 押すと日時の窓が開き、確定でこの行へ `@日付 時刻..終了` を書く
  const when = el(doc, 'p', 'carry-context-schedule');
  when.append(
    el(
      doc,
      'span',
      'carry-context-schedule-text',
      model.schedule === null
        ? '日時: なし'
        : `日時: ${model.schedule.date}${model.schedule.time === null ? '' : ` ${formatTimeSpan(model.schedule.time, model.schedule.endTime)}`}`,
    ),
    taskScheduleButton(doc, model.lid, model.line, model.schedule !== null, 'carry-context-set-schedule'),
  );
  pop.append(when);

  const here = el(doc, 'section', 'carry-context-here');
  here.append(el(doc, 'h3', 'carry-context-here-title', 'このノート'));
  const where = [model.here.section === null ? null : `見出し: ${model.here.section}`, model.here.parent === null ? null : `親: ${model.here.parent}`]
    .filter((s): s is string => s !== null)
    .join('・');
  if (where !== '') here.append(el(doc, 'p', 'carry-context-where', where));
  here.append(el(doc, 'p', 'carry-context-progress', progressText(model.here)));
  here.append(groupList(doc, model.here, 'carry-context-here-list'));
  pop.append(here);

  const o = model.origin;
  if (o.status === 'none') return;
  const sec = el(doc, 'section', 'carry-context-origin');
  sec.append(el(doc, 'h3', 'carry-context-origin-title', o.status === 'ok' ? `起点のノート(${o.title})` : `起点のノート(${o.date})`));
  if (o.status === 'missing') {
    sec.append(el(doc, 'p', 'carry-context-origin-missing', ORIGIN_MISSING_NOTE));
    pop.append(sec);
    return;
  }
  const g = o.group;
  const owhere = g.matched ? (g.section === null ? '同じ項目の周り' : `見出し: ${g.section}`) : '同じ項目が見つからないため、ノート全体';
  sec.append(el(doc, 'p', 'carry-context-where', owhere));
  sec.append(el(doc, 'p', 'carry-context-progress', progressText(g)));
  sec.append(groupList(doc, g, 'carry-context-origin-list'));
  const open = el(doc, 'button', 'carry-context-open-origin', '起点ノートを開く');
  open.type = 'button';
  open.setAttribute('data-pkc-action', 'select-entry');
  open.setAttribute('data-pkc-entry', o.lid);
  open.title = `${o.title} のノートを開きます`;
  sec.append(open);
  pop.append(sec);
}

/** 「日時を決める」ボタンの書く先の属性(#2153 段 2)。 */
export const TASK_SCHEDULE_LID_ATTR = 'data-pkc-schedule-lid';
export const TASK_SCHEDULE_BUTTON_ATTR = 'data-pkc-task-schedule';

/** 「日時を決める」/「日時を変更」のボタン(ポップオーバーと閲覧画面のタスク行で同じ 1 本)。 */
export function taskScheduleButton(doc: Document, lid: string, line: number, has: boolean, field: string): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.setAttribute('data-pkc-field', field);
  // ⚠ action の名前は字で書く(出口の走査が静的に追えるように)
  b.setAttribute('data-pkc-action', 'schedule-task-line');
  b.setAttribute(TASK_SCHEDULE_LID_ATTR, lid);
  b.setAttribute('data-pkc-task-line', String(line));
  b.textContent = has ? '日時を変更' : '日時を決める';
  b.title = has ? 'このタスクの日時を変えます(日付を空にすると外します)' : 'このタスクに日付と時刻を付けます';
  return b;
}

/**
 * 🔴 **閲覧画面の未完了タスク行に「日時」の小さなボタンを添える**(#2153 段 2)── 編集へ入らずに日時を付ける・変える。
 * ⚠ 字は時計の絵(`aria-hidden`)だけで、名前は `aria-label` / `title`。ホバー・フォーカスで濃くなる(CSS)。
 * ⚠ 完了した項目・隠れた行(読む側が読まない行)には付けない。描画のたびに呼ぶ(冪等)。
 */
export function syncTaskScheduleButtons(host: HTMLElement, body: string, lid: string): void {
  const doc = host.ownerDocument;
  const lines = body.split('\n');
  const keep = new Set<Element>();
  for (const box of Array.from(host.querySelectorAll<HTMLInputElement>('input.pkc-task-checkbox[data-pkc-task-line]'))) {
    // ⚠ 付箋・埋め込み(別のノートの行)の中のチェックには付けない ── 書く先のノートが違う
    if (box.closest('[data-pkc-field="place-body"]') !== null || lidOfNode(box, lid) !== lid) continue;
    const n = Number(box.getAttribute('data-pkc-task-line'));
    const raw = Number.isInteger(n) ? lines[n] : undefined;
    if (raw === undefined || box.checked || /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]/.test(raw)) continue;
    const li = box.parentElement;
    if (li === null) continue;
    const has = taskLineSchedule(raw) !== null;
    const key = `${String(n)}|${lid}|${has ? '1' : '0'}`;
    let btn = Array.from(li.children).find(
      (c) => c.hasAttribute(TASK_SCHEDULE_BUTTON_ATTR) && c.getAttribute('data-pkc-task-schedule-key') === key,
    ) as HTMLButtonElement | undefined;
    if (btn === undefined) {
      for (const old of Array.from(li.children)) if (old.hasAttribute(TASK_SCHEDULE_BUTTON_ATTR)) old.remove();
      btn = taskScheduleButton(doc, lid, n, has, 'task-schedule');
      btn.setAttribute(TASK_SCHEDULE_BUTTON_ATTR, '');
      btn.setAttribute('data-pkc-task-schedule-key', key);
      const label = has ? '日時を変更' : '日時を決める';
      btn.textContent = '';
      btn.append(iconSpan('clock'));
      btn.setAttribute('aria-label', label);
      const nested = Array.from(li.children).find((c) => c.tagName === 'UL' || c.tagName === 'OL');
      if (nested === undefined) li.append(btn);
      else li.insertBefore(btn, nested);
    }
    keep.add(btn);
  }
  for (const old of Array.from(host.querySelectorAll(`[${TASK_SCHEDULE_BUTTON_ATTR}]`))) if (!keep.has(old)) old.remove();
}

export interface CarryContextController {
  /** 開いていなければ、モデルの用意(非同期)を待ってから開く。同じバッジで開いていれば閉じる。 */
  toggle(anchor: HTMLElement, load: () => Promise<CarryContextModel | null>): void;
  close(returnFocus: boolean): void;
  isOpen(): boolean;
  dispose(): void;
}

const controllers = new WeakMap<HTMLElement, CarryContextController>();

/** その root のポップオーバーの口(無ければ据える)。 */
export function carryContextController(root: HTMLElement): CarryContextController {
  const have = controllers.get(root);
  if (have !== undefined) return have;
  const doc = root.ownerDocument;
  const win = doc.defaultView as Window & typeof globalThis;
  const canPopover = typeof win.HTMLElement.prototype.showPopover === 'function';
  let anchor: HTMLElement | null = null;
  /** 読み込みの世代 ── 古い読み込みが後から返っても開かない。 */
  let gen = 0;

  const popOf = (): HTMLElement => {
    let pop = root.querySelector<HTMLElement>(`[data-pkc-region="${CARRY_POPOVER_REGION}"]`);
    if (pop === null) {
      pop = doc.createElement('div');
      pop.setAttribute('data-pkc-region', CARRY_POPOVER_REGION);
      pop.setAttribute('popover', 'manual');
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-labelledby', 'pkc-carry-context-title');
      pop.tabIndex = -1;
      pop.hidden = true;
      root.append(pop);
    }
    return pop;
  };

  const place = (): void => {
    const pop = popOf();
    if (anchor === null) return;
    if (!anchor.isConnected) {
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

  const setExpanded = (target: HTMLElement | null): void => {
    for (const b of Array.from(root.querySelectorAll<HTMLElement>(`[${CARRY_BADGE_ATTR}]`)))
      b.setAttribute('aria-expanded', b === target ? 'true' : 'false');
  };

  const close = (returnFocus: boolean): void => {
    gen += 1;
    const was = anchor;
    anchor = null;
    const pop = root.querySelector<HTMLElement>(`[data-pkc-region="${CARRY_POPOVER_REGION}"]`);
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
    setExpanded(null);
    if (returnFocus && was !== null && was.isConnected) was.focus({ preventScroll: true });
  };

  const open = (target: HTMLElement, model: CarryContextModel): void => {
    const pop = popOf();
    announcePopoverOpen(root, 'carry-context');
    anchor = target;
    paintCarryContext(pop, model);
    pop.hidden = false;
    if (canPopover) {
      try {
        if (!pop.matches(':popover-open')) pop.showPopover();
      } catch {
        /* 接続前など。fixed のまま出す */
      }
    }
    setExpanded(target);
    place();
    pop.focus({ preventScroll: true });
  };

  const isOpen = (): boolean => anchor !== null;
  const insidePop = (t: EventTarget | null): boolean => {
    const pop = root.querySelector(`[data-pkc-region="${CARRY_POPOVER_REGION}"]`);
    return pop !== null && t instanceof win.Node && pop.contains(t);
  };
  const onDown = (ev: Event): void => {
    if (!isOpen() || insidePop(ev.target)) return;
    if (ev.target instanceof win.Element && ev.target.closest(`[${CARRY_BADGE_ATTR}]`) !== null) return;
    close(false);
  };
  const onKey = (ev: Event): void => {
    const k = ev as KeyboardEvent;
    if (k.key !== 'Escape' || !isOpen()) return;
    // 🔴 Esc は背後のノート選択解除などへ伝えない
    k.preventDefault();
    k.stopImmediatePropagation();
    close(true);
  };
  const onPopClick = (ev: Event): void => {
    const t = ev.target;
    if (!(t instanceof win.Element) || !insidePop(t)) return;
    // 「起点ノートを開く」で役目を終える(開いた先を覆わない)
    if (t.closest('[data-pkc-action="select-entry"]') !== null) close(false);
  };
  const onOtherOpen = (ev: Event): void => {
    if ((ev as CustomEvent<string>).detail !== 'carry-context' && isOpen()) close(false);
  };
  const onScroll = (): void => {
    if (isOpen()) place();
  };
  root.addEventListener('click', onPopClick);
  root.addEventListener(POPOVER_OPEN_EVENT, onOtherOpen);
  doc.addEventListener('pointerdown', onDown, true);
  doc.addEventListener('keydown', onKey, true);
  win.addEventListener('resize', onScroll);

  const ctrl: CarryContextController = {
    toggle(target, load) {
      if (isOpen() && anchor === target) {
        close(true);
        return;
      }
      const mine = ++gen;
      void load().then(
        (model) => {
          if (mine !== gen || model === null || !target.isConnected) return;
          open(target, model);
        },
        () => {
          /* 読めなかった ── 開かない */
        },
      );
    },
    close,
    isOpen,
    dispose() {
      close(false);
      root.removeEventListener('click', onPopClick);
      root.removeEventListener(POPOVER_OPEN_EVENT, onOtherOpen);
      doc.removeEventListener('pointerdown', onDown, true);
      doc.removeEventListener('keydown', onKey, true);
      win.removeEventListener('resize', onScroll);
      controllers.delete(root);
    },
  };
  controllers.set(root, ctrl);
  return ctrl;
}
