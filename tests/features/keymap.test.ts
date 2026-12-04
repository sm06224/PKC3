/**
 * ショートカットキーの割当(#256。user 指示 2026-08-18
 * 「PKC2 相当以上のショートカットキー機能とショートカットキーのカスタマイズ機能、
 * デフォルトは PKC2 の操作感に寄せること」)。
 *
 * 🔴 守る主張:
 * 1. **Ctrl と ⌘ は同じ**(PKC2 は片方の経路で厳密比較していて mac で沈黙した)
 * 2. **同じ物理キーは 1 つの名前になる**(`code` があってもなくても)
 * 3. **既定そのものが自分の検査を通る**(守れない条件を書かない ── CLAUDE.md §1)
 * 4. **文脈が重ならない割当はぶつかっていない**(行の Tab と編集の Tab は別)
 * 5. 壊れた保存で**近道が全部死なない**
 */
import { describe, expect, it } from 'vitest';
import {
  KEY_COMMANDS,
  baseKeyOf,
  chordFromString,
  chordLabel,
  chordOf,
  chordToString,
  contextsOverlap,
  defaultBindings,
  findCommand,
  matchCommand,
  resolveBindings,
  sameChord,
  validateBinding,
  type KeyContext,
} from '../../src/features/keymap';
import { isAsidePane, type ViewMode } from '../../src/adapter/state/app-state';

/** `KeyboardEvent` の形だけ作る(happy-dom を要らなくする ── ここは純関数)。 */
function ev(
  init: Partial<{
    key: string;
    code: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
  }>,
): {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
} {
  return {
    key: init.key ?? '',
    code: init.code ?? '',
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
  };
}

describe('打鍵 → 和音', () => {
  it('🔴 Ctrl と ⌘ は同じ割当になる(mac で沈黙する近道を作らない)', () => {
    const ctrl = chordOf(ev({ key: 'n', code: 'KeyN', ctrlKey: true }));
    const cmd = chordOf(ev({ key: 'n', code: 'KeyN', metaKey: true }));
    expect(ctrl).not.toBeNull();
    expect(chordToString(ctrl!)).toBe('Mod+N');
    expect(chordToString(cmd!)).toBe('Mod+N');
  });

  it('🔴 `code` があるときは修飾で化けない(mac の Alt+[ は key が別物になる)', () => {
    // mac で Option+[ を押すと `key` は `“`。`code` を見ていれば同じ物理キーである
    const macAlt = chordOf(ev({ key: '“', code: 'BracketLeft', altKey: true }));
    const winAlt = chordOf(ev({ key: '[', code: 'BracketLeft', altKey: true }));
    expect(chordToString(macAlt!)).toBe('Alt+BracketLeft');
    expect(chordToString(winAlt!)).toBe('Alt+BracketLeft');
  });

  it('🔴 `code` が無い打鍵も同じ名前へ寄せる(合成 event / 仮想キーボード)', () => {
    // ⚠ ここが無いと `[` と `BracketLeft` が別名になり、**割当が片方でしか効かない**
    expect(chordToString(chordOf(ev({ key: '[', altKey: true }))!)).toBe('Alt+BracketLeft');
    expect(chordToString(chordOf(ev({ key: '?', ctrlKey: true, shiftKey: true }))!)).toBe(
      'Mod+Shift+Slash',
    );
    expect(chordToString(chordOf(ev({ key: 'b', ctrlKey: true }))!)).toBe('Mod+B');
    expect(chordToString(chordOf(ev({ key: ' ' }))!)).toBe('Space');
  });

  it('修飾キー単独は割当にならない', () => {
    expect(chordOf(ev({ key: 'Control', ctrlKey: true }))).toBeNull();
    expect(chordOf(ev({ key: 'Shift', shiftKey: true }))).toBeNull();
    expect(baseKeyOf(ev({ key: 'Meta' }))).toBeNull();
  });

  it('名前つきキーはそのまま(F キー / 矢印 / Escape)', () => {
    expect(baseKeyOf(ev({ key: 'F1', code: 'F1' }))).toBe('F1');
    expect(baseKeyOf(ev({ key: 'ArrowLeft', code: 'ArrowLeft' }))).toBe('ArrowLeft');
    expect(baseKeyOf(ev({ key: 'Escape', code: 'Escape' }))).toBe('Escape');
    // NumpadEnter は Enter と同じ意味へ寄せる(押した人にとって同じ鍵)
    expect(baseKeyOf(ev({ key: 'Enter', code: 'NumpadEnter' }))).toBe('Enter');
  });
});

describe('文字列との往復', () => {
  it('修飾語の綴りは吸収する(Ctrl / Cmd / Meta / Mod)', () => {
    expect(sameChord('Ctrl+B', 'Mod+B')).toBe(true);
    expect(sameChord('Cmd+b', 'Mod+B')).toBe(true);
    expect(sameChord('Meta+B', 'Mod+B')).toBe(true);
    expect(sameChord('Alt+B', 'Mod+B')).toBe(false);
  });

  it('刻印で書いても同じ物理キーに寄る', () => {
    expect(sameChord('Alt+[', 'Alt+BracketLeft')).toBe(true);
    expect(sameChord('Mod+,', 'Mod+Comma')).toBe(true);
  });

  it('知らない修飾語は黙って落とさない(null を返す)', () => {
    expect(chordFromString('Hyper+B')).toBeNull();
    expect(chordFromString('')).toBeNull();
  });

  it('画面に出す形は mac と win で変わる(割当そのものは 1 つ)', () => {
    expect(chordLabel('Mod+Shift+Z', false)).toBe('Ctrl + Shift + Z');
    expect(chordLabel('Mod+Shift+Z', true)).toBe('⌘ + ⇧ + Z');
    expect(chordLabel('Alt+BracketLeft', false)).toBe('Alt + [');
    expect(chordLabel('Alt+ArrowDown', false)).toBe('Alt + ↓');
  });
});

describe('割当の検め', () => {
  const base = defaultBindings();

  it('🔴 修飾の無い割当は断る(その面で字が打てなくなる)', () => {
    expect(validateBinding('create-entry', 'B', base)?.kind).toBe('bare');
    expect(validateBinding('create-entry', '1', base)?.kind).toBe('bare');
  });

  it('文字を打つ鍵でないものは修飾なしで許す(既定がそう作られている)', () => {
    // ⚠ ここを閉じると **自分の既定(Tab / Escape / F1)が自分の検査に落ちる**
    expect(validateBinding('row-commit', 'Tab', base)).toBeNull();
    /**
     * ⚠ **空いている鍵で試す** ── `F7` は 2026-08-19 に
     *   `dual-new-folder`(古典 4 実装が一致している割当)が取ったので、
     *   ここで使うと**衝突の検出が正しく働いた**ことを失敗として読むことになる。
     * ⚠ **`F9` も 2026-08-25 に埋まった**(`dual-preview`)── この test は
     *   「空いている鍵」を必要とするので、**埋まるたびに空いている鍵へ動かす**。
     *   🔑 落ちたら、まず**この行の鍵が誰かに取られていないか**を見ること
     *   (「検出が働いた」を「壊れた」と読まないため)。
     */
    expect(validateBinding('open-help', 'F10', base)).toBeNull();
  });

  it('🔴 コピー・貼り付けなどは横取りさせない', () => {
    expect(validateBinding('create-entry', 'Mod+C', base)?.kind).toBe('refused');
    // ⚠ Ctrl+W はタブを閉じる操作 ── 理由の字が当たっていること(#1087)
    expect(validateBinding('create-entry', 'Mod+W', base)?.message).toContain('タブやウィンドウの操作');
    expect(validateBinding('create-entry', 'Mod+V', base)?.kind).toBe('refused');
    expect(validateBinding('create-entry', 'Mod+W', base)?.kind).toBe('refused');
  });

  it('🔴 文脈が重なる相手とはぶつかる / 重ならない相手とはぶつからない', () => {
    // 全域どうし: ノートを作る に「編集する」の割当を当てるとぶつかる
    const clash = validateBinding('create-entry', 'Mod+E', base);
    expect(clash?.kind).toBe('conflict');
    expect(clash?.withCommandId).toBe('edit-entry');
    // 🔴 どうすれば付くかまで言う(2026-10-13)── 相手の名前と、先に外すこと
    expect(clash?.message).toContain('先にそちらの × で外してください');
    // 行の欄 と 2 列の編集欄 は同時に効かない ── `Escape` は両方の既定である
    expect(contextsOverlap(['row'], ['editor'])).toBe(false);
    expect(validateBinding('row-cancel', 'Escape', base)).toBeNull();
    // 全域は document で受けるので**全部と重なる**
    expect(contextsOverlap(['global'], ['row'])).toBe(true);
  });

  /**
   * 🔴 **鍵を持たない操作**(= 名前で呼ぶだけの操作。#582 段②-2)。
   *
   * ## なぜ「空にしない」を緩めたか
   *
   * 🔑 元の戒めの**目的**は「user が割当を変えたとき元へ戻せなくなる」ことの予防で、
   *   **一度も鍵を持たない操作には当たらない**(戻る先が「割当なし」なので失われない)。
   * 🔴 一方で、パレット(`palette-rows.ts`)は **この表だけを回して行を作る** ──
   *   鍵を要求すると「**名前で呼べる = 鍵が割り当ててある**」になり、
   *   鍵を付けられない操作(実測 **151 件**)が 1 つもパレットに出せない。
   *
   * ## ⚠ 身元で持つ(数で縛らない)
   *
   * 数で縛ると「**うっかり既定を消した**」と「**名前で呼ぶだけの操作を足した**」が
   * 区別できない ── 足す人はここに id を書く。
   *
   * 🔑 **いまは空である**(段②-2 は器を開けるだけで、行は 1 つも増やさない)。
   * ⚠ 空でも下の検査は空振りしない ── `KEYLESS` に載っていない全員が
   *   「既定を持つ」側で検められる(= 62 件が実際に見られている)。
   */
  /**
   * 🔴 **#950 段②**: 帯に既にボタンが在る 3 つ ── マウスだけで完結するので、
   *   鍵の枠(15 個の設定 flag とは別枠だが、既定の割当は有限)を消費しない。
   */
  const KEYLESS: readonly string[] = [
  // 🔑 #1042 C3(裁定 2026-09-25 Q3 = A)で `deselect-entry` に既定 `Escape` が付いた
  // (専用の文脈 `reading` を作って `global` の重なりを避けた。定義の docstring)
  'format-table', 'format-codeblock', 'format-math', 'insert-callout', 'pin-note', 'unpin-note',
  // #2132: このノートを画像でコピー / PNG で書き出す(PDF と同じく「操作を探す」から呼ぶ)
  'copy-note-image', 'export-note-png',
  // v4.0 Phase 1 / PR-03: 印刷レイアウト表示の切替(既定の鍵の衝突を作らない ── 設定から割り当てる)
  'toggle-print-layout',
  // 🔴 #1982 段 5-4: タブを閉じる / 開き直す ── 操作を探す・タブの右クリックから(既定の鍵は次・前の 2 つだけ。裁定 6.1-7)
  'tab-close', 'tab-reopen',
  'format-callout-note', 'format-callout-tip', 'format-callout-info', 'format-callout-important', 'format-callout-warning', 'format-callout-caution', 'format-callout-danger', 'format-callout-summary',
  // 🔴 #1171: 表の列幅を揃える ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  'align-table',
  // 🔴 #1233: 選んだ字を整える 5 つ ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる(既定を置くと割当と重なる)
  'tidy-join-lines', 'tidy-to-halfwidth', 'tidy-kana-to-fullwidth', 'tidy-squeeze-blank-lines', 'tidy-strip-bullets',
  // 🔴 #2001 段 3: 見出しの段を変える ── 「操作を探す」から呼ぶ(`Alt+Shift+…` をこれ以上消費しない)。鍵は user が設定で割り当てる
  'cycle-heading',
  // 🔴 #1017 C5(Gemini 裁定 B): メッセージを開く ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  'open-messages',
  // 🔴 #1447: 字幕ファイル(.srt)で書き出す ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  'export-transcript-srt',
  // 🔴 #1447: 字幕(SRT)を本文の末尾に埋め込む ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  'embed-transcript-srt',
  // 🔴 #1440: このノートを Markdown で書き出す ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  'export-note-markdown',
  // 🔴 #1660: このノートを PDF で書き出す ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  'export-note-pdf',
  // 🔴 #1640 ②: 前の日・次の日のノートを開く ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  'open-prev-day-note',
  'open-next-day-note',
  // 開いているノートをアプリで開く(#1966 3-3)── 右の列の「アプリで開く ▾」と「操作を探す」から呼ぶ
  'diff-with-history',
  'open-in-sql',
  // 前の日の未完了を引き継ぐ(#1966 4-4)── 日付ノートの上のボタンと「操作を探す」から呼ぶ
  'carry-over-tasks',
  // タスクセットを展開(#2153 段 3)── 日付ノートの上のボタンと「操作を探す」から呼ぶ
  'expand-task-set',
  // 🔴 #1452 案 1: マニュアルを別のウィンドウで開く ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  'open-manual-window',
  // 🔴 2026-10-11: このノートのリンクをコピー(外から開けるリンク)── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  'copy-entry-link',
  'duplicate-entry',
  // 🔴 #582 段③ 第 1 群(Gemini の回答 = #1163 依頼 16): 名前で呼べなかった「高」の 18 件 ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  // ⚠ 2026-10-12(#1087 流れ 29): 18 件のうち open-today だけ既定 Alt+T を持つようになったので、この一覧から外した(他の 17 件は鍵なし)
  'add-relation', 'add-tag', 'append-entry', 'attach-file', 'clear-entry-date', 'refresh-query', 'stack-save',
  'copy-note-md', 'copy-note-rich', 'copy-note-html', 'export-messages', 'export-settings',
  'schedule-quick-add', 'schedule-today', 'export-schedule-ics', 'toggle-show-done', 'toggle-show-archived', 'toggle-show-undated',
  // 🔴 #582 段③ 第 2 群: 名前で呼べなかった「高」の 26 件 ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  'renumber-lists', 'sort-tasks', 'run-sql', 'sql-er-toggle', 'sql-schema-to-note', 'sql-to-note', 'start-audio-capture', 'start-screen-capture', 'start-timer', 'clear-selection', 'show-trash', 'hide-trash', 'replace-all', 'dual-tab-add', 'clear-kind-filter', 'toggle-filer-flatten', 'db-check', 'storage-profile', 'contacts-quick-add', 'export-vcards', 'open-system-notices', 'add-url-tile', 'pc-pick-folder', 'hide-history',
  // 🔴 #582 段③ 第 3 群: カーソルの位置に入れる 2 件 ── 「操作を探す」から呼ぶ(開いたときの範囲を戻してから押す)。鍵は user が設定で割り当てる
  'insert-diagram', 'insert-widget-template', 'insert-icon',
  // 🔴 #582 段③ 第 4 群: 録音・録画の最中と切り出し 6 件 + 検索の帯を閉じる 1 件 ── 「操作を探す」から呼ぶ。鍵は user が設定で割り当てる
  'stop-capture', 'capture-stop', 'capture-trim-start', 'capture-trim-end', 'capture-trim-run', 'capture-trim-clear', 'search-jump-end',
  // 🔴 #582 段③(Gemini の回答 = #1163 の依頼 22 の Q3 = A): 選択範囲をコピー ── 「操作を探す」を開く前の読む面の選択をコピーする。鍵は user が設定で割り当てる
  'copy-selection-md',
  // 🔴 #1163 依頼 153(Gemini 回答 = 推薦どおり ②): ノートの並べ替え ── 「操作を探す」から呼ぶ。`Alt+↑/↓` は本文の行の入れ替えなので既定は置かない
  // ⚠ `undo-trash`(ゴミ箱へ移した直後の元に戻す)は依頼 132 で既定 `Ctrl+Z`(フォルダの表)を持つようになったので、この一覧から外した
  'move-order-up', 'move-order-down',
  // 台帳 #1852 N1 / 依頼 324 A: 2 ペインで移した直後の「元に戻す」── 「操作を探す」から呼ぶ。2 ペインの `Ctrl+Z` は `undo-trash` が持っているので既定は置かない
  'undo-dual-move'];

  it('🔴 鍵を持たない操作の一覧は、身元で持つ', () => {
    const ids = new Set(KEY_COMMANDS.map((c) => c.id));
    for (const id of KEYLESS) {
      expect(ids.has(id), `${id} は KEY_COMMANDS に無い(一覧が腐っている)`).toBe(true);
    }
    // ⚠ 空振り防止 ── 表そのものが空なら、下の「既定を持つ」検査も何も見ていない
    expect(KEY_COMMANDS.length, '表が空(前提が崩れている)').toBeGreaterThan(20);
  });

  it('🔴 既定そのものが検めを通る(守れない条件を書いていない)', () => {
    // ⚠ CLAUDE.md §1「主張そのものが成り立たない」の予防 ──
    //    既定が自分の検査に落ちる状態を、機械で止める
    for (const cmd of KEY_COMMANDS) {
      if (KEYLESS.includes(cmd.id)) {
        expect(
          cmd.defaults.length,
          `${cmd.id} は「鍵を持たない」側に挙げてあるのに、既定が在る`,
        ).toBe(0);
      } else {
        expect(cmd.defaults.length, `${cmd.id} に既定が無い`).toBeGreaterThan(0);
      }
      for (const chord of cmd.defaults) {
        const problem = validateBinding(cmd.id, chord, base);
        expect(problem, `${cmd.id} の既定 ${chord} が断られる: ${problem?.message ?? ''}`).toBeNull();
      }
    }
  });

  it('🔴 id は重複しない(設定画面に同じ行が 2 度出ない)', () => {
    const ids = KEY_COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('上書きの解決', () => {
  it('知らない id と読めない割当は捨てる(古い保存で壊れない)', () => {
    const b = resolveBindings({ 'ghost-command': ['Mod+G'], 'create-entry': ['Mod+G', 42, 'Zzz+Q'] });
    expect(b['ghost-command']).toBeUndefined();
    expect(b['create-entry']).toEqual(['Mod+G']);
  });

  it('🔴 空配列は「割当なし」として尊重する(既定へ戻さない)', () => {
    const b = resolveBindings({ 'create-entry': [] });
    expect(b['create-entry']).toEqual([]);
    // ⚠ 触っていないものは既定のまま
    expect(b['open-help']).toEqual(findCommand('open-help')?.defaults);
  });

  it('壊れた保存でも既定が生きる', () => {
    const b = resolveBindings({});
    expect(b['create-entry']).toEqual(['Alt+N']);
  });
});

describe('打鍵 → コマンド', () => {
  const base = defaultBindings();
  const match = (e: ReturnType<typeof ev>, c: KeyContext) => matchCommand(chordOf(e), c, base);

  it('文脈ごとに引く', () => {
    expect(match(ev({ key: 'n', code: 'KeyN', altKey: true }), 'global')).toBe('create-entry');
    // ⚠ 同じ打鍵でも面が違えば当たらない
    expect(match(ev({ key: 'n', code: 'KeyN', altKey: true }), 'row')).toBeNull();
    expect(match(ev({ key: 'Tab', code: 'Tab' }), 'row')).toBe('row-commit');
    expect(match(ev({ key: 'Tab', code: 'Tab' }), 'editor')).toBeNull();
  });

  it('書式は 2 列の編集でも 1 面の行でも効く(同じ操作を 2 つの id にしない)', () => {
    const e = ev({ key: 'b', code: 'KeyB', ctrlKey: true });
    expect(match(e, 'editor')).toBe('format-bold');
    expect(match(e, 'row')).toBe('format-bold');
  });

  it('別名(複数の割当)がどれも効く', () => {
    expect(match(ev({ key: 's', code: 'KeyS', metaKey: true }), 'editor')).toBe('commit-edit');
    expect(match(ev({ key: 'Enter', code: 'Enter', metaKey: true }), 'editor')).toBe('commit-edit');
  });

  it('🔴 上書きすると既定は当たらなくなる(足すだけの実装を許さない)', () => {
    const b = resolveBindings({ 'create-entry': ['Alt+J'] });
    expect(matchCommand(chordOf(ev({ key: 'j', code: 'KeyJ', altKey: true })), 'global', b)).toBe(
      'create-entry',
    );
    expect(
      matchCommand(chordOf(ev({ key: 'n', code: 'KeyN', altKey: true })), 'global', b),
      '既定が残っている(上書きが「足すだけ」になっている)',
    ).toBeNull();
  });
});

/**
 * 🔴 **わきの面(ノートを映さない面)は、鍵でも打鍵中に開ける**
 * (user 目線レビュー U-8、2026-08-22)。
 *
 * ⚠ 直す前は **4 つのうち 2 つ**(`open-flags` / `open-help`)しか名乗っておらず、
 *   **マウスでは 4 つとも開くのに、鍵では 2 つだけ**という非対称だった ──
 *   user 裁定 2026-08-08「ノートを映さない面は編集中でも開ける」は
 *   *面の側では*守られているのに、*鍵の側で*落ちていた。
 *
 * 🔑 **全数で見る** ── `isAsidePane` に面を足した人が、鍵の宣言を足し忘れたら
 *   ここが落ちる。⚠ 表は手で書くが、**`isAsidePane` の全数を覆っているか**も
 *   併せて検算する(表だけ書くと、面を足しても表に載らず素通りする)。
 *
 * ⚠ **名乗りは通行証ではない** ── 門は「名乗る **かつ** 和音が文字を打たない」の
 *   2 条件である。だから `Alt+3` / `Alt+6` は名乗っても通らない。それは仕様で
 *   あって欠陥ではない(本文に記号が入るのを防ぐ)ので、ここでは**宣言だけ**を見る。
 */
describe('🔴 わきの面の鍵(user 目線レビュー U-8)', () => {
  /** わきの面 → それを開くコマンド。⚠ 面を足したらここも足す。 */
  const ASIDE_COMMANDS: Record<string, string> = {
    settings: 'open-settings',
    flags: 'open-flags',
    help: 'open-help',
    dual: 'view-dual',
  };

  it('🔴 4 つとも whileTyping を名乗る(マウスと鍵で開ける面が食い違わない)', () => {
    for (const [pane, id] of Object.entries(ASIDE_COMMANDS)) {
      const cmd = findCommand(id);
      expect(cmd, `${id} というコマンドが無い(id を変えた?)`).toBeDefined();
      expect(cmd?.whileTyping, `${pane} は鍵では編集中に開けない(面の側とだけ食い違う)`).toBe(
        true,
      );
    }
  });

  it('⚠ 表が isAsidePane の全数を覆っている(面を足したら気づける)', () => {
    const ALL: readonly ViewMode[] = [
      'detail',
      'query',
      'dual',
      'settings',
      'flags',
      'help',
    ];
    const panes = ALL.filter((v) => isAsidePane(v));
    expect(
      [...panes].sort(),
      '上の表が古い ── わきの面が増減している',
    ).toEqual(Object.keys(ASIDE_COMMANDS).sort());
  });

  /**
   * 🔴 **ノートを映す面で打鍵中に名乗ってよいのは、断る門が在るものだけ**
   * (#721 で書き直した)。
   *
   * ## ⚠ 直す前のこの検査は、ほぼ空振りだった
   *
   * 対照群は `['view-calendar', 'view-kanban', 'view-query']` を回していたが、
   * 🔴 **`view-calendar` / `view-kanban` という命令は存在しない**(#292 段⑤ で
   * 中央の面から降りた)── `if (!cmd) continue` で素通りするので、実際に見ていたのは
   * **`view-query` 1 件だけ**だった。
   * ⚠ そのうえ主張(「名乗らせると編集中に本文が消える」)は**成り立たない** ──
   *   `SET_VIEW_MODE` の reducer が編集中の `query` を**声に出して断る**ので本文は
   *   消えない(`tests/adapter/state.test.ts`「編集中は集計を開けません」が門を pin)。
   *   CLAUDE.md §1「主張そのものが成り立たない条件」。
   *
   * 🔑 だから見る物を変えた:**ノートを映す面(`isAsidePane` でない)のうち、
   *   打鍵中に名乗っているのはどれか**を身元で pin する。
   * ⚠ ここは**面の性質**だけを見る ── 一覧が黙って動かないことは
   *   `tests/adapter/keymap-binding.test.ts` が全数で見る(2 つの検査で役割を分ける)。
   */
  it('🔴 ノートを映す面で打鍵中に名乗るのは、本文へ戻る道と集計だけ', () => {
    /**
     * 中央の面を開く命令 → その面。⚠ わきの面は上の表(`ASIDE_COMMANDS`)を**裏返して**
     * 使う ── 同じ対応を 2 度書かない(CLAUDE.md §7)。
     */
    const VIEW_COMMANDS: Record<string, ViewMode> = {
      ...Object.fromEntries(Object.entries(ASIDE_COMMANDS).map(([view, id]) => [id, view])),
      'view-detail': 'detail',
      'view-query': 'query',
    };
    // 空振り防止 ── 表が実在しない命令を並べていたら(旧版がそうだった)ここで落ちる
    for (const id of Object.keys(VIEW_COMMANDS))
      expect(findCommand(id), `${id} という命令が無い(表が古い)`).toBeDefined();
    const noteFacing = Object.entries(VIEW_COMMANDS)
      .filter(([id, view]) => !isAsidePane(view) && findCommand(id)?.whileTyping === true)
      .map(([id]) => id);
    /**
     * 🔑 **2 つだけ**。どちらも「押しても打ちかけが消えない」ことが実装で保証されている:
     *   `view-detail` … 編集の面**そのもの**へ戻る(reducer の「本文へ戻る道は塞がない」)
     *   `view-query`  … 編集中は reducer が**声に出して断る**(面は動かない)
     * ⚠ ここへ 3 つ目を足すなら、**その面にも断る門が在るか**を先に確かめること。
     */
    expect([...noteFacing].sort(), 'ノートを映す面が、断る門なしに打鍵中を名乗っている').toEqual(
      ['view-detail', 'view-query'],
    );
  });
});

describe('🔴 割り当ての断り文に、相手の効く場所を添える(#1087 の見直し 2026-10-14)', () => {
  it('🔴 同じ名前の操作が 2 か所にあっても、どちらにぶつかったか分かる', () => {
    // 「ノートを作る」は全域(create-entry)と 2 ペイン(dual)の 2 つ
    const same = KEY_COMMANDS.filter((c) => c.label === 'ノートを作る');
    expect(same.length, '前提が崩れている(同じ名前の操作が 1 つになった)').toBe(2);
    const msgs = same.map((other) => {
      // other にだけ使われていない鍵を割り当て、重なる別の操作へ同じ鍵を割り当てようとする
      const chord = 'Alt+Shift+F11';
      const me = KEY_COMMANDS.find(
        (c) => c.id !== other.id && c.label !== 'ノートを作る' && contextsOverlap(c.contexts, other.contexts),
      )!;
      const p = validateBinding(me.id, chord, { ...defaultBindings(), [other.id]: [chord] });
      expect(p?.kind, `${other.id} にぶつからない`).toBe('conflict');
      expect(p?.withCommandId).toBe(other.id);
      return p!.message;
    });
    expect(msgs[0], '2 つのメッセージが同じ(どちらか分からない)').not.toBe(msgs[1]);
    expect(msgs.join('\n')).toContain('効く場所: 画面のどこでも');
    expect(msgs.join('\n')).toContain('効く場所: 2 ペインだけの操作');
  });

  it('🔴 同じ場所で効かない操作どうしは、同じ割当にできる(マニュアルの説明の裏取り)', () => {
    // 行の欄だけ(row-cancel など)と、2 ペインの編集だけ(commit-edit)は重ならない
    expect(contextsOverlap(['row'], ['editor'])).toBe(false);
    // 全域は、どの場所とも重なる
    expect(contextsOverlap(['global'], ['row'])).toBe(true);
  });
});

describe('#1087 素の Tab は、既定に Tab を持つ操作だけ', () => {
  const bindings = defaultBindings();

  it('🔴 既定に Tab を持たない操作へは、Tab も Shift+Tab も付けられない(画面の「キーを割り当てる」と同じ)', () => {
    for (const chord of ['Tab', 'Shift+Tab']) {
      const p = validateBinding('create-entry', chord, bindings);
      expect(p?.kind, `${chord} が受理された`).toBe('bare');
    }
  });

  it('対照: 既定に Tab を持つ操作(行の確定 / 反対のペインへ移る)は Tab も Shift+Tab も通る', () => {
    expect(validateBinding('row-commit', 'Tab', bindings)).toBeNull();
    expect(validateBinding('row-commit', 'Shift+Tab', bindings)).toBeNull();
    // 前提: 反対のペインへ移る の既定は Tab(これが変わったらこの対照は意味を失う)
    expect(findCommand('dual-other-pane')?.defaults).toEqual(['Tab']);
    expect(validateBinding('dual-other-pane', 'Tab', bindings)).toBeNull();
  });

  it('対照: Tab に修飾が付けば、他の操作にも付けられる(Mod+Tab は別の話)', () => {
    expect(validateBinding('create-entry', 'Alt+Tab', bindings)?.kind).not.toBe('bare');
  });
});

describe('#1087 フォルダの表と、本文を読む面の Escape', () => {
  it('🔴 表の操作へ Escape は付けられない(読む面の「閉じる」の Escape と重なる)', () => {
    expect(contextsOverlap(['filer'], ['reading'])).toBe(true);
    expect(contextsOverlap(['dual'], ['window'])).toBe(true);
    // 向きを入れ替えても同じ(読む面の操作へ、表の操作が持つ鍵を付けるほうも断る)
    expect(contextsOverlap(['reading'], ['filer'])).toBe(true);
    expect(contextsOverlap(['window'], ['dual'])).toBe(true);
    expect(validateBinding('deselect-entry', 'F2', defaultBindings())?.withCommandId, '表の「名前を変える」の F2').toBe('filer-rename');
    const bindings = defaultBindings();
    const filerOnly = KEY_COMMANDS.find((c) => c.id === 'filer-rename')!;
    const p = validateBinding(filerOnly.id, 'Escape', bindings);
    expect(p?.kind, '表の操作に Escape が付いた').toBe('conflict');
    expect(['deselect-entry', 'close-pane']).toContain(p?.withCommandId);
    const dualOnly = KEY_COMMANDS.find((c) => c.contexts.length === 1 && c.contexts[0] === 'dual')!;
    expect(validateBinding(dualOnly.id, 'Escape', bindings)?.kind, '2 ペインの操作に Escape が付いた').toBe('conflict');
  });

  /**
   * 🔴 重なり扱いを広げた日の全数検査:既定の全組で、同じ鍵を持つ組は 0 件のまま。
   * 空振り防止に、広げた結果として「新しく重なり扱いになった組」が実在することも見る。
   */
  it('既定の全組で、重なりは 0 件のまま(新しく重なり扱いになった組が実在する前提つき)', () => {
    let newlyOverlapping = 0;
    const clashes: string[] = [];
    for (const a of KEY_COMMANDS) {
      for (const b of KEY_COMMANDS) {
        if (a.id >= b.id || !contextsOverlap(a.contexts, b.contexts)) continue;
        const isTable = (cs: readonly KeyContext[]): boolean => cs.some((c) => c === 'filer' || c === 'dual');
        const isReading = (cs: readonly KeyContext[]): boolean => cs.some((c) => c === 'reading' || c === 'window');
        const viaTable = (isTable(a.contexts) && isReading(b.contexts)) || (isReading(a.contexts) && isTable(b.contexts));
        if (viaTable) newlyOverlapping += 1;
        // 全域どうし・同じ文脈の組は、広げる前から重なり扱い ── 既定が通っていることは 3 番の test が見ている
        for (const x of a.defaults) {
          for (const y of b.defaults) {
            if (viaTable && sameChord(x, y)) clashes.push(`${a.id} / ${b.id} ${x}`);
          }
        }
      }
    }
    expect(newlyOverlapping, '前提: 新しく重なり扱いになった組が無い').toBeGreaterThan(0);
    expect(clashes, '既定の割り当てが、新しい重なり扱いでぶつかる').toEqual([]);
  });
});
