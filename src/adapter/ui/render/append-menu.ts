/**
 * 🔴 **追記欄の `＋`(添付・挿入の一覧)の項目の表**(#2170 段 1。正本 `docs/development/ui-toolbar-menu-standard-2026-12.md` §7)。
 *
 * > Issue #2170「左: `+` ボタン(1 クリック/タップで『ファイルを添付 / 画像 / 日付を挿入 / タスクセット』等を出す統合メニュー)」
 *
 * 🔑 **項目は 1 本の表**(ここ)── 一覧を開く受け手(`binder.ts` の `open-append-menu`)と unit が同じ表を読む。
 * 🔑 **実行の口を新しく作らない**(`context-menu.ts` の戒め)── 項目は `data-pkc-action` を持つただのボタンで、
 *   受け手は既にある物へ繋ぐ:
 *   - 添付・画像 … 貼り付けと同じ差し込み(`insertPasted`。資産に置いて参照の行を打っていた所へ差す)
 *   - 日付・時刻 … ショートカットキー(`Ctrl + D` / `Ctrl + :`)と同じ `NOW_STAMP_COMMANDS`
 *   - チェック項目 … 書式の「チェック」と同じ `applyFormat('task')`
 *   - タスクセット … 日付ノートのバーと同じ `expand-task-set`(条件も同じ `taskSetPlan`)
 * ⚠ 打つ欄へ入れる項目(添付〜チェック項目)は**送るまでノートに書かない**(追記欄の字に入るだけ)。
 *   タスクセットだけは既存の受け手どおり、選んだ束をノートの末尾へ直に加える(説明でそう言う)。
 */
import type { MenuItem } from './context-menu';
import type { IconName } from './icons';

/** 打つ欄へ入れる項目の種類(`data-pkc-append-op` の値)。 */
export type AppendInsertOp = 'file' | 'image' | 'paste-image' | 'date' | 'time' | 'task';

/** 項目の種類を運ぶ属性(一覧のボタンが持つ。受け手 `append-insert` が読む)。 */
export const APPEND_OP_ATTR = 'data-pkc-append-op';

/** `＋` ボタンの名前と説明(標準書 §5「名前: 起きること」)。 */
export const APPEND_MENU_NAME = '添付・挿入メニューを開く';
export const APPEND_MENU_TITLE = '添付・挿入: ファイル添付・画像・日付・タスクセットなどを挿入';

/** ファイル・画像を選ぶ常設の欄(`data-pkc-field`)。⚠ 動的に作らない(ブラウザの「押した直後」の要件と smoke の `setInputFiles` の両方に効く ── `attach-input` と同じ作法)。 */
export const APPEND_FILE_INPUT = 'append-file-input';
export const APPEND_IMAGE_INPUT = 'append-image-input';

interface AppendMenuRow {
  readonly action: 'append-insert' | 'expand-task-set';
  readonly op?: AppendInsertOp;
  readonly icon: IconName;
  readonly label: string;
  readonly hint: string;
  readonly group: 'attach' | 'insert' | 'task';
}

/**
 * 項目の並び(標準書 §7: アイコン + 説明的な名前。説明は一覧の下の説明欄に出る)。
 * ⚠ 名前は動詞で終える(何が起きるかが名前で分かる)。
 */
export const APPEND_MENU_ROWS: readonly AppendMenuRow[] = [
  {
    action: 'append-insert',
    op: 'file',
    icon: 'clip',
    label: 'ファイルを添付',
    hint: 'ファイルを選んで、追記する内容に添付の行を入れます(追記すると本文に入ります)',
    group: 'attach',
  },
  {
    action: 'append-insert',
    op: 'image',
    icon: 'image',
    label: '画像を入れる',
    hint: '画像を選んで、追記する内容に入れます(スマホではカメラや写真からも選べます)',
    group: 'attach',
  },
  {
    action: 'append-insert',
    op: 'paste-image',
    icon: 'paste',
    label: 'クリップボードの画像を貼る',
    hint: 'コピーしてある画像を、追記する内容に貼ります(貼り付け Ctrl + V と同じです)',
    group: 'attach',
  },
  {
    action: 'append-insert',
    op: 'date',
    icon: 'calendar',
    label: '今日の日付を挿入',
    hint: 'カーソルの位置に、今日の日付と曜日を入れます',
    group: 'insert',
  },
  {
    action: 'append-insert',
    op: 'time',
    icon: 'clock',
    label: '現在時刻を挿入',
    hint: 'カーソルの位置に、いまの時刻を入れます',
    group: 'insert',
  },
  {
    action: 'append-insert',
    op: 'task',
    icon: 'fmt-task',
    label: 'チェック項目(タスク)を挿入',
    hint: 'カーソルの行をチェック項目(- [ ])にします',
    group: 'insert',
  },
  {
    action: 'expand-task-set',
    icon: 'check-box',
    label: 'タスクセットを展開',
    hint: '定型のチェックリスト(タスクセット)を選んで、このノートの末尾に加えます',
    group: 'task',
  },
];

/** 日付・時刻の項目 → ショートカットキーと同じ命令(字の形は `NOW_STAMP_COMMANDS` の 1 か所)。 */
export const APPEND_STAMP_COMMAND: Readonly<Partial<Record<AppendInsertOp, string>>> = {
  date: 'insert-now-date-weekday',
  time: 'insert-now-time',
};

/** 押されたボタンから種類を読む(知らない値は `null`)。 */
export function appendOpOf(el: Element): AppendInsertOp | null {
  const v = el.getAttribute(APPEND_OP_ATTR);
  return APPEND_MENU_ROWS.some((r) => r.op === v) ? (v as AppendInsertOp) : null;
}

/** `＋` の一覧の項目。⚠ 空にしない(一覧は追記欄が出ている間だけ開ける)。 */
export function appendMenuItems(): MenuItem[] {
  return APPEND_MENU_ROWS.map((r) => ({
    action: r.action,
    label: r.label,
    icon: r.icon,
    hint: r.hint,
    group: r.group,
    ...(r.op === undefined ? {} : { attrs: { [APPEND_OP_ATTR]: r.op } }),
  }));
}
