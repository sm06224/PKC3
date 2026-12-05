/**
 * 🔴 **日付ノートの「前の日 / 次の日 / 引き継ぎ / タスクセット」**(#1640 項 2 → #2177 段 0 でアイコンの並びへ)。
 *
 * - 出すのは**題名が日付(`2026-10-15` の形)のノートを読んでいるとき**だけ。それ以外は何も出さない(器ごと隠す)。
 * - 行き先は `adjacentDateNote`(「操作を探す」の「前の日のノートを開く」と同じ 1 本 ── 判定を 2 本にしない)。
 *   その向きに日付のノートが無いボタンは押せない形で出す(押しても何も起きないボタンを作らない)。
 * - 本文には触らない・ノートは増えない。押した先の日が `title` で分かる。
 *
 * 🔑 **項目の正本は {@link dayNavModel} の 1 本**(#2177 段 0。標準書 §3 Tier 3)── アイコンの並び(ここ)と
 *   「その他」のメニュー(`binder.ts` の `noteMenuItems`)が同じ表から描く。名前・説明・押せるかを 2 か所に書かない。
 *   受け手も同じ `data-pkc-action`(`open-adjacent-day` / `carry-over-tasks` / `expand-task-set`)。
 * 🔑 置き場所は `detail.ts` の `placeChrome` が決める ── PC・タブレットは操作のバーの中(1 段)、
 *   スマホは上部のバーのすぐ下の細い 2 段目(日付を真ん中に出す)。この file は中身だけを描く。
 */
import type { EntryMeta } from '@core/model/entry-meta';
import { adjacentDateNote, isDateTitle } from '@features/schedule/today-note';
import { iconButton, markIconOnly } from './icons';

/** 器の印(`detail.ts` が組む)。 */
export const DAY_NAV_FIELD = 'detail-day-nav';

/** 日付ノートの操作 1 つ(アイコンのボタンとメニューの項目の共通の元)。 */
export interface DayNavItem {
  readonly action: 'open-adjacent-day' | 'carry-over-tasks' | 'expand-task-set';
  /** `open-adjacent-day` だけが持つ向き。 */
  readonly dir?: 'prev' | 'next';
  /** `ACTION_ICONS` の鍵(向きごとに絵が違う)。 */
  readonly iconKey: 'day-prev' | 'day-next' | 'carry-over-tasks' | 'expand-task-set';
  /** ボタンの名前(`aria-label`。短い)。 */
  readonly name: string;
  /** メニューに出す名前(動詞で終える)。 */
  readonly menuLabel: string;
  /** 押すと何が起きるか(`title` の後半・メニューの説明)。 */
  readonly hint: string;
  readonly disabled: boolean;
}

export interface DayNavModel {
  /** そのノートの日付(= 題名)。 */
  readonly title: string;
  readonly items: readonly DayNavItem[];
}

/**
 * 🔴 **日付ノートの操作の表**。日付のノートでなければ `null`(何も出さない)。
 * ⚠ 未完了の有無は本文を読まないと分からないので、ここでは見ない
 *   (押して 0 件なら「引き継ぐ未完了はありません」と言う ── 黙らない)。
 */
export function dayNavModel(metas: ReadonlyMap<string, EntryMeta>, lid: string): DayNavModel | null {
  const cur = metas.get(lid);
  if (cur === undefined || cur.archived || !isDateTitle(cur.title)) return null;
  const title = cur.title;
  const prev = adjacentDateNote(metas.values(), title, 'prev');
  const next = adjacentDateNote(metas.values(), title, 'next');
  const move = (dir: 'prev' | 'next', to: EntryMeta | null): DayNavItem => ({
    action: 'open-adjacent-day',
    dir,
    iconKey: dir === 'prev' ? 'day-prev' : 'day-next',
    name: dir === 'prev' ? '前の日' : '次の日',
    menuLabel: dir === 'prev' ? '前の日のノートを開く' : '次の日のノートを開く',
    hint:
      to === null
        ? dir === 'prev'
          ? 'これより前の日付のノートはありません'
          : 'これより後の日付のノートはありません'
        : `${to.title} のノートを開きます(ノートがある日だけ飛びます)`,
    disabled: to === null,
  });
  return {
    title,
    items: [
      move('prev', prev),
      move('next', next),
      {
        // 🔴 「前の日」と同じ行き先(いちばん近い前の日付のノート)からコピーする(#1966 4-4)
        action: 'carry-over-tasks',
        iconKey: 'carry-over-tasks',
        name: '前の日の未完了を引き継ぐ',
        menuLabel: '前の日の未完了を引き継ぐ',
        hint:
          prev === null
            ? 'これより前の日付のノートはありません'
            : `${prev.title} の未完了のチェック項目をこのノートの末尾に加え、${prev.title} の行は取り消し線とこのノートへのリンクに変えます`,
        disabled: prev === null,
      },
      {
        // 🔴 定型のチェックリストをこの日のノートの末尾へ展開する(#2153 段 3)。「操作を探す」と同じ受け手
        action: 'expand-task-set',
        iconKey: 'expand-task-set',
        name: 'タスクセットを展開',
        menuLabel: 'タスクセットを展開',
        hint: `定型のチェックリスト(タスクセット)を選んで、${title} のノートの末尾に加えます`,
        disabled: false,
      },
    ],
  };
}

/** 同じ中身かを見る鍵(同じなら描き直さない ── 焦点を握っているボタンを作り直さない)。 */
function keyOf(model: DayNavModel | null): string {
  if (model === null) return '';
  return `v2|${model.title}|${model.items.map((i) => `${i.disabled ? '0' : '1'}${i.hint}`).join('|')}`;
}

export function paintDayNav(
  host: HTMLElement,
  metas: ReadonlyMap<string, EntryMeta>,
  lid: string,
): void {
  const model = dayNavModel(metas, lid);
  const key = keyOf(model);
  if (host.getAttribute('data-pkc-day-nav-key') === key) return;
  host.setAttribute('data-pkc-day-nav-key', key);
  host.textContent = '';
  host.hidden = model === null;
  if (model === null) {
    host.removeAttribute('role');
    host.removeAttribute('aria-label');
    return;
  }
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', `${model.title} の日付ノートの操作`);
  for (const item of model.items) {
    const b = markIconOnly(iconButton(item.action, item.name, item.iconKey));
    if (item.dir !== undefined) b.setAttribute('data-pkc-dir', item.dir);
    b.setAttribute('aria-label', item.name);
    // 🔑 名前を先に、起きることを後ろに(アイコンだけのボタンは `title` が名前の唯一の見える場所)
    b.title = `${item.name}: ${item.hint}`;
    b.disabled = item.disabled;
    host.append(b);
    if (item.dir === 'prev') {
      // 🔑 いまの日付(スマホの 2 段目だけ CSS が出す。PC・タブレットは題名がすぐ上に出ているので隠す)
      const date = document.createElement('span');
      date.setAttribute('data-pkc-field', 'day-nav-date');
      date.textContent = model.title;
      host.append(date);
    }
  }
}
