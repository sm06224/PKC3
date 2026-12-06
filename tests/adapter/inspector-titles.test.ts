/** @vitest-environment happy-dom */
/**
 * 🔴 **情報ペインの「操作の帯」のボタンは、全部「何が起きるか」を持っている**(2026-08-29)。
 *
 * ## なぜ要るか
 *
 * `InspectorRenderer.render` は最後に **全ボタンの `title` を
 * `entryActionHint(action, …)` で上書きする**(表の実体は `features/entry-actions.ts` の
 * `ENTRY_ACTION_HINTS`。⚠ 2026-08-29 まで `inspector.ts` の `ACTION_TITLES` だった)── 表に鍵が無い操作は
 * **説明が空のまま**配られる。⚠ 実際 `copy-entry-ref` / `copy-plain-markdown` の
 * 2 つがそうなっていた(前者は `render` の中で説明を代入する行が在ったのに、
 * この上書きに**必ず負ける**ので一度も画面に出ていない)。
 *
 * ⚠ この面のボタンは **字が短い**(「書き出す」「素の Markdown」)ので、
 *   説明が無いと**何が起きるか読めない** ── とくに `copy-` が 2 つ並ぶ所は
 *   区別が付かない。
 *
 * 🔑 **数を実数で pin する**(空振り防止)── ボタンを増やした人がここで気づく。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { initialState, reduce } from '../../src/adapter/state/app-state';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { InspectorRenderer } from '../../src/adapter/ui/render/inspector';
import { entryMenuActions } from '../../src/features/entry-actions';

const meta = (lid: string, title: string, archetype: EntryMeta['archetype']): EntryMeta => ({
  lid,
  title,
  archetype,
  createdAt: null,
  updatedAt: null,
  entryOrder: 1,
  status: null,
  date: null,
  archived: false,
  bodyChars: null,
});

beforeEach(() => {
  document.body.textContent = '';
});

/**
 * 🔴 **見るのは「操作の帯」だけ**(2026-08-29 の着地前レビュー R-3)。
 *
 * ⚠ 1 稿目は面の全ボタンを拾い、題名も「全部のボタンが」と書いていたが、
 *   **主張が製品について偽**だった ── 関係の相手 / 参照元 / 集まり先に出る
 *   `select-entry` のボタンは `title` を持たない(`inspector.ts:473 / :539 / :564`)。
 *   ⚠ しかも台が `relations: []` / `backlinks: null` なので、**その 3 経路を
 *   1 度も通っていなかった**(CLAUDE.md §2「弱いのではなく走っていない」)── 
 *   つまり守っていたのは「この台が出す分は持っている」だけである。
 * 🔑 **主張と観測範囲を揃える** ── あちらは**ノートの題名がそのまま字**なので、
 *   説明が無くても押した結果が読める(押す = そのノートへ行く)。
 *   説明が要るのは**動詞が短い操作の帯**のほうである。
 */
function actionButtons(root: HTMLElement): HTMLButtonElement[] {
  return [
    ...root.querySelectorAll<HTMLButtonElement>(
      '[data-pkc-field="inspector-actions"] button[data-pkc-action]',
    ),
  ];
}

/**
 * 🔴 **操作の帯に出るボタン**(等値で pin する ── W-4)。
 * ⚠ 台は**フォルダ**にしてある ── `export-folder` は種類で畳まれるので、
 *   ノートで描くとその 1 つを**一度も見ない**(未実行の経路になる)。
 */
const EXPECTED_ACTIONS: readonly string[] = [
  // 🔴 常用の 4 つ(#1982 段 1。user 裁定 2026-11-19 = 決定 3)── 画面に見えるのはここまで。残りは「その他 ▾」の元
  'start-edit',
  // 🔴 外から開けるリンク(2026-10-11)
  'copy-entry-link',
  // 🔴 付箋(#685 段②、2026-09-04)── ⋯ と情報ペインの両方に出す
  'open-note-window',
  'open-inspector-more',
  // 🔴 ここから「その他 ▾」の元(隠した器 `inspector-more-source`。今までの並びのまま)
  'copy-entry-ref',
  'copy-plain-markdown',
  // 🔴 保存したスタックを載せる(#633 段③)── スタックの入れ物のときだけ出る(他では hidden)
  'stack-load',
  'adopt-external-images',
  // 🔴 「書き出す ▾」(#1029 / #501)── 書き出し系は下の隠した器へ移った
  'open-export-menu',
  // 🔴 「アプリで開く ▾」(#1966 3-3)── 書き出すの隣
  'open-app-menu',
  'show-history',
  // 🔴 左の列の整理 3 つ(#215)── 右クリックと同じ並び(履歴の下・削除の上)
  'rename-entry-begin',
  'move-to-folder',
  // 🔴 ノートを複製する(#1163 依頼 169)── 移すの下
  'duplicate-entry',
  'note-label-set',
  // 🔴 種類を変える(台帳 #1852 I2 / 依頼 157)── ノートとログだけ見える(他では hidden)
  'change-entry-kind',
  'create-in-folder',
  // 🔴 ゴミ箱を開く(#1646 の 1)── 削除の隣(開く → 移す)
  'open-trash',
  'delete-entry',
  // 🔴 以下は一覧の項目の元(隠した器 `inspector-export-source`。並びは右クリックの書き出し群と同じ)
  'export-entry',
  'export-entry-html',
  'export-folder',
  // 🔴 このフォルダを配布パッケージで書き出す(#2098 後半)── バックアップの隣(同じ「このフォルダ」の塊)
  'export-folder-site',
  'export-entry-docx',
  'export-entry-pptx',
  'export-entry-pdf',
  // 🔴 本文そのままの .md(2026-10-11 から右の列にも)── PDF の直後
  'export-entry-markdown',
  // 🔴 メールに貼れる下書き(#1459 段②)── Markdown の直後
  'copy-entry-mail',
  // 🔴 印刷イメージを画像にする 2 つ(#2132)── メール下書きの直後(右クリックと同じ並び)
  'copy-entry-image',
  'export-entry-png',
  // 🔴 文字起こしの字幕ファイル(#1447)── 時刻つきの行があるノートだけ見える
  'export-entry-srt',
];

describe('情報ペインの操作の帯の説明(2026-08-29)', () => {
  it('🔴 操作の帯のボタンが全部「何が起きるか」を持っている(空の tooltip が無い)', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const inspector = new InspectorRenderer(buildShell(root).inspector);
    const s = reduce(initialState, {
      type: 'SYS_BOOTED',
      cid: 'c1',
      // ⚠ フォルダにする ── `export-folder` は種類で畳まれるので、
      //   ノートで描くとその 1 つを**一度も見ない**(未実行の経路になる)
      metas: [meta('n1', '議事録', 'folder')],
      relations: [],
    }).state;
    inspector.render(reduce(s, { type: 'SELECT_ENTRY', lid: 'n1' }).state);

    const btns = actionButtons(root);
    /**
     * 🔴 **等値で pin する**(2026-08-29 の着地前レビュー W-4)。
     * ⚠ 1 稿目は `toBeGreaterThanOrEqual(12)` で、docstring は「増やした人が気づく」と
     *   書いていたが、**床は増加も、3 つ消えたことも検出しない**。
     * ⚠ 増減したらこの数を直すこと ── 直さないと落ちる = 忘れられない。
     */
    expect(
      btns.map((b) => b.getAttribute('data-pkc-action')),
      '操作の帯のボタンが変わった(増減したらこの表を直す)',
    ).toEqual(EXPECTED_ACTIONS);
    const naked = btns
      .filter((b) => b.title.trim() === '')
      .map((b) => b.getAttribute('data-pkc-action'));
    expect(naked, '説明が空のボタンがある(何が起きるか読めない)').toEqual([]);
  });

  /**
   * 🔴 **`copy-` が 2 つ並ぶので、説明が違うことまで見る**。
   * ⚠ 「全部 1 文字以上」だけだと、**同じ字を両方に入れる**変異が生き延びる ──
   *   user が読むのは「どちらを押すか」を決めるためである。
   */
  it('🔴 「参照をコピー」と「素の Markdown」の説明が別物である', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const inspector = new InspectorRenderer(buildShell(root).inspector);
    const s = reduce(initialState, {
      type: 'SYS_BOOTED',
      cid: 'c1',
      metas: [meta('n1', '議事録', 'text')],
      relations: [],
    }).state;
    inspector.render(reduce(s, { type: 'SELECT_ENTRY', lid: 'n1' }).state);
    const t = (a: string): string =>
      root.querySelector<HTMLElement>(`[data-pkc-action="${a}"]`)?.title ?? '';
    expect(t('copy-entry-ref'), '参照の説明が無い').not.toBe('');
    expect(t('copy-plain-markdown'), '素の Markdown の説明が無い').not.toBe('');
    expect(t('copy-entry-ref'), '2 つの説明が同じ(どちらを押すか決められない)').not.toBe(
      t('copy-plain-markdown'),
    );
  });

  /**
   * 🔴 **情報ペインと右クリックが、同じ操作に同じ説明を出す**(着地前レビュー 🔴2)。
   *
   * ⚠ この主張は **`entry-actions.ts` の test にも `inspector.ts` の test にも書けない**
   *   ── 片方は表を、もう片方は DOM を見るので、**その間の配線**は誰も通らない
   *   (CLAUDE.md §7「合意を見る場所を別に 1 つ作る」)。
   * ⚠ 1 稿目の parity は `entryMenuActions().hint` を `entryActionHint()` と比べており、
   *   **同じ関数を同じ引数で 2 回呼ぶ同語反復**だった(レビューが拾った)。
   * 🔑 ここは**実物の情報ペインが描いた `title`** と、**右クリックが配る `hint`** を突き合わせる。
   *
   * ⚠ 実害の形:情報ペインは以前 `archetype: null` を固定して渡していたので、
   *   種類で変わる説明を足した日に**右クリックだけが新しい字を出す**
   *   ── 同じボタンが面によって別のことを言う。
   */
  it('🔴 情報ペインの説明と、右クリックの説明が一致する', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const inspector = new InspectorRenderer(buildShell(root).inspector);
    const s = reduce(initialState, {
      type: 'SYS_BOOTED',
      cid: 'c1',
      // ⚠ **フォルダにする** ── 種類で畳まれる `export-folder` を突き合わせに含める
      metas: [meta('n1', '議事録', 'folder')],
      relations: [],
    }).state;
    // 🔴 本文が届いた状態で突き合わせる(#1982 段 1: 「ノートを編集する」は本文が届くまで「読み込んでいます…」に替わる ──
    //   右クリックも `withEditReady` で同じ字へ替わる。届いた後の字は 1 本 = 正本の説明)
    const selected = reduce(s, { type: 'SELECT_ENTRY', lid: 'n1' }).state;
    inspector.render(reduce(selected, { type: 'BODY_LOADED', lid: 'n1', body: '本文\n' }).state);

    const hints = new Map(
      entryMenuActions({ archetype: 'folder', linkedFile: null }).map((a) => [a.action, a.hint]),
    );
    const shared = actionButtons(root).filter((b) =>
      hints.has(b.getAttribute('data-pkc-action') ?? ''),
    );
    // ⚠ 空振り防止 ── 突き合わせが 0 件でも「全部一致」は真になる
    expect(shared.length, '両方の面に在る操作が拾えていない(台の空振り)').toBeGreaterThanOrEqual(8);
    for (const b of shared) {
      const a = b.getAttribute('data-pkc-action') ?? '';
      /**
       * 🔴 #2177 段 2: 画面に出す常用(1 段のバー)の説明は「名前: 起きること」(標準書 §5)── 起きることの字は右クリックと同じ 1 本。
       *   名前は右クリックの字(`aria-label`)。「編集」だけはショートカットキーを末尾に添える(`hintTitle`)。
       */
      const name = b.closest('[data-pkc-group="primary"]') !== null ? b.getAttribute('aria-label') : null;
      if (name !== null) {
        expect(b.title.startsWith(`${name}: ${hints.get(a)!}`), `${a} の説明が面で食い違っている: ${b.title}`).toBe(true);
        continue;
      }
      expect(b.title, `${a} の説明が面で食い違っている`).toBe(hints.get(a));
    }
  });
});
