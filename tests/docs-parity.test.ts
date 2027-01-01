/** @vitest-environment happy-dom */
/**
 * P7 段⑥: **マニュアルが実装から遅れたら落とす**。
 *
 * 🔴 doc は「書いた時」ではなく「**次に読む時**」に正しくないと意味がない。
 * マニュアルは実装への主張の束であり、主張は黙って腐る ── PKC2 は
 * 「廃止済み flag への言及」「変わった手順」で実際に腐らせた。
 *
 * ⚠ **全部は縛れない**(散文は機械では読めない)。ここが縛るのは
 * **一覧・数・語彙**という、ずれたら user が確実に困るものだけである。
 * 縛っていない主張が嘘になる可能性は残る ── だから doc 側にも
 * 「いま動くものだけを書く」と明記してある。
 */
import { OFFICE_PACK_APPROX, OFFICE_PACK_APPROX_MB } from '../src/features/office/office-pack-size';
import { describe, expect, it } from 'vitest';
import {
  KEY_COMMANDS,
  REFUSED,
  chordFromString,
  chordLabel,
  typesCharacter,
  validateBinding,
} from '../src/features/keymap';
import { SettingsRenderer } from '../src/adapter/ui/render/settings';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildShell } from '../src/adapter/ui/render/shell';
import { InspectorRenderer } from '../src/adapter/ui/render/inspector';
import {
  COLLECTION_COMMANDS,
  SETTINGS_COMMANDS,
  buildSettingsCommands,
} from '../src/adapter/ui/render/commands';
import { showUpdateCard } from '../src/adapter/ui/render/update-card';
import { RENDERABLE_FENCE_LANGS } from '../src/features/markdown/markdown-render';
import { initialState, viewModeLabel, type ViewMode } from '../src/adapter/state/app-state';
import { openableViewNames } from '../src/adapter/platform/deep-link';
import {
  NOTICES,
  NOTICE_KEEP_MAX,
  NOTICE_READABLE_TEXT,
  NOTICE_SHOW_MAX,
} from '../src/features/notice/notice-log';
import { PORTABLE_KEYS } from '../src/features/settings/settings-file';
import { PASTE_SOURCES } from '../src/features/markdown/paste-source';
import { MAX_TABS } from '../src/features/relation/dual-pane';
import { RELATION_KINDS } from '../src/features/relation/kinds';
import { MAX_SMART_TAGS, smartCondError } from '../src/features/smart/smart-spec';
import { MARKDOWN_EXTENSIONS } from '../src/features/import/plain-markdown';
import { REVISION_KEEP_LATEST } from '../src/adapter/platform/storage/store-port';
import { REBUILD_LOST } from '../src/features/storage/container-rebuild';
import { THEMES } from '../src/adapter/ui/render/theme';
import { PAGE_FORMATS } from '../src/features/page-format';
import { EDITOR_MODES } from '../src/features/editor-mode';
import { SEALED_ARCHETYPES, SEALED_VIEWS } from '../src/features/sealed';
import { buildFormatBar, colorLabel, formatMenuLabel, formatToolLabel, FORMAT_MORE_MENU_LABEL } from '../src/adapter/ui/render/format-bar';
import { visibleBarItems, menuBarItems, moreBarItems, type BarItem } from '../src/features/markdown/format-bar-layout';
import { BAR_FORMAT_OPS, FORMAT_OPS } from '../src/features/markdown/text-ops';
import { APPENDABLE_ARCHETYPES } from '../src/features/flavor/append-spec';
import { buildOfficePackPanel } from '../src/adapter/ui/render/office-pack-panel';
import { OfficePackState } from '../src/adapter/ui/render/office-entry-view';
import { codeOnly } from './helpers/code-only';
import { ENTRY_ACTION_LABELS } from '../src/features/entry-actions';
import { takeFenceAsset } from '../src/features/markdown/fence-asset';
import { readFenceAssetText } from '../src/features/asset/fence-asset-read';

/** src 配下の TS を全部集める(「無い」ことの主張を file 単位で逃さない)。 */
function srcFiles(dir = 'src', out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) srcFiles(full, out);
    else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/**
 * コメント行を落とす。⚠ **「在る」ことを主張する検査**でだけ使う ──
 * 注釈が検査を満たしてしまうと、実装を消しても緑になる(P8 段⑦ で実際に踏んだ)。
 * ⚠ 逆に「**無い**」ことを主張する検査(drag&drop)には掛けない ── そちらは
 * 広く拾うほうが安全側(コメントで誤検知して落ちるのは、見逃すよりずっとよい)。
 */

import { TILE_ICON_CHOICES } from '../src/features/icon/tile-icons';
import { withBuiltinTiles } from '../src/features/launcher/tiles';
import { RELATION_MAP_DEPTH } from '../src/adapter/ui/render/relation-map';
import { MAX_DEPTH } from '../src/features/relation/neighbourhood';
import { readReducerSource } from './helpers/reducer-source';
import {
  scanHeadings,
  sectionByTitle,
  occurrences,
  sectionContaining,
  type MdHeading,
} from './helpers/manual-style';

const MANUAL = readFileSync('docs/manual.md', 'utf-8');

/**
 * 🔴 **マニュアルの見出しを 1 か所で拾う**(2026-09-08、#793)。
 *
 * ⚠ 直す前は**同じ走査が 4 か所**に写されていた(番号と日付 / 節を指す参照 /
 *   記号 / 守れていない条)── 4 つとも「囲みの中の `#` は見出しではない」を
 *   自前で持っており、⚠ **どれか 1 つを直しても他の 3 つは古いまま**になる
 *   (CLAUDE.md §7「同じ問いに答える口が 2 つあると、片方だけ壊しても届かない」)。
 *
 * 🔑 **関数で渡す**(MANUAL に固定しない)── 下の対照群で
 *   「囲みの中を数えていないこと」を**自前の小さな原稿**で見るためである。
 *   ⚠ いまのマニュアルの囲みの中には `#` の行が **6 件**在るが、
 *   どれも H5 でも同名でもないので、**本文に当てるだけでは除外が効いているか
 *   分からない**(変異試験が SURVIVED で教えた)。
 *
 * 🔑 走査の本体は `tests/helpers/manual-style.ts`(書き方の門 `tests/manual-style.test.ts` と共有)。
 */

/** マニュアルの見出し(段つき)。⚠ **これを使う** ── 面ごとに走査を書かない。 */
const MANUAL_HEADINGS: readonly MdHeading[] = scanHeadings(MANUAL);

const SHELL = readFileSync('src/adapter/ui/render/shell.ts', 'utf-8');
const COMMANDS = readFileSync('src/adapter/ui/render/commands.ts', 'utf-8');

/**
 * 🔴 **左の探す欄の字を、マニュアルが引いているか**(#852、2026-09-13)。
 *
 * ⚠ この欄の字を「探す」→「本文ごと探す」に変えた日、**4 つの門は 1 つも鳴らなかった** ──
 *   マニュアルには「欄には『探す』と出ています」と書いてあったので、
 *   **その瞬間に嘘になった**のに誰も止めなかった。
 * 🔑 だから**画面に出る字そのもの**を source から引き、マニュアルに在ることを見る
 *   (⚠ 字を決め打ちで pin しない ── 次に変える人が**両方**直す形にする)。
 */
const ENTRY_FILTER_PLACEHOLDER = /filter\.placeholder = '([^']+)'/.exec(
  readFileSync('src/adapter/ui/render/shell.ts', 'utf-8'),
)?.[1];

const DETAIL = readFileSync('src/adapter/ui/render/detail.ts', 'utf-8');
const BINDER = readFileSync('src/adapter/ui/actions/binder.ts', 'utf-8');
/**
 * 🔴 **説明の正本は `features/entry-actions.ts`**(2026-08-29、#587 C-1)。
 * ⚠ 元は `inspector.ts` に在ったが、**右クリックにも同じ説明を出す**ために移した ──
 *   ここを向け直さないと、検査は**移した先を 1 度も読まない**(在るのに無いと言う)。
 */
const ENTRY_ACTION_SRC = readFileSync('src/features/entry-actions.ts', 'utf-8');const MIGRATION = readFileSync('docs/migration-from-pkc2.md', 'utf-8');

/** shell を 1 度だけ組んで、以後はこれを見る。 */
const root = ((): HTMLElement => {
  const el = document.createElement('div');
  buildShell(el);
  return el;
})();

/** shell が実際に描いたボタンの文言(`data-pkc-action` で引く)。 */
function buttonLabels(action: string): string[] {
  // ⚠ 図案(絵文字)は別の span に入っている ── **文字だけ**を読む
  // (`textContent` だと図案が混ざり、マニュアルとの突合が壊れる)
  return [...root.querySelectorAll(`[data-pkc-action="${action}"]`)]
    .filter((b) => b.tagName === 'BUTTON')
    .map((b) => b.querySelector('[data-pkc-field="label"]')?.textContent ?? b.textContent ?? '');
}

/**
 * 🔴 **文言そのものを pin する**。「マニュアルに `**<文言>**` が在るか」だけでは
 * 足りない ── `バックアップ` を `保存` に改名する変異が**生き残った**。
 * マニュアル「編集と保存」の「書く → **保存**」(編集ボタンの話)に**たまたま救われて**いた。
 * 散文は何にでも当たるので、**期待する一覧を literal で持つ**しかない。
 * 改名したらここが落ちる = マニュアルも直せ、という合図になる。
 */
const EXPECTED_LABELS = {
  // ⚠ 種類は `<select>` で選ぶので、ボタンは 1 つ(P8)
  // ⚠ P10 で**分割ボタン**になった ── 文言は「+ <いま選んでいる種類>」で、
  // 起動直後は先頭の種類(ノート)。⚠ 種類の一覧は `pick-create-kind` 側で見る
  'create-entry': ['+ ノート'],
  /**
   * 種類の一覧(分割ボタンの ▼ の中)。⚠ **等値**で見る ── 封印中のものが
   * 混ざったら落ちる(封印の pin と二重に効く)。
   */
  'pick-create-kind': ['ノート', 'ログ', '表', 'フォルダ', 'スマートフォルダ', 'テンプレート'],
  // ⚠ **アプリ全体**のものだけ(P8 段⑤。P10 で上の帯は撤去され、左の列の下へ)
  //    フラグは P11 で追加 ── 設定(user 開放)とは**別の面**にする(user 裁定 2026-08-07)
  // ⚠ 集計(#184)は**一番上** ── 日々使う面を、困ったときに見る面より手前に置く
  // ⚠ **2 ペインはここに無い**(user 指摘 2026-08-19)── アプリの一覧の
  //    組み込みタイルが導線である(Office と同じ形)。ここはアプリ全体の操作だけ
  // ⚠ 「設定」→「システム」(#1017 段⓪、user 裁定 2026-09-20)── 内部の id は変えず、
  //    画面の字だけ変わった
  'set-view': ['集計', 'システム', 'フラグ', 'ヘルプ'],
  // 探し方は**左の列**が持つ
  // ⚠ 2026-08-23 に「予定」を足した(#292 段③)── 等値なので足し忘れると落ちる
  // ⚠ 2026-08-27 に「連絡先」を足した(#278 段①)
  // ⚠ 録ったもの(#683 段①、2026-09-09)── 左の列の 6 枚目のタブ
  // ⚠ 「一覧」は #813 段③ で外した(タブは 5 枚。事実が動いたので数を直した)
  // ⚠ 「PC」を足した(#215 段①、2026-10-02。字は裁定 A で「パソコン」から「PC」へ)── 左の列の 6 枚目のタブ
  'set-browse': ['フォルダ', 'アプリ', '予定', '連絡先', '音/動画', 'PC', 'グラフ', '時間', '手書き', 'シェル'],
  // 🔴 2026-11-23: 「バックアップを書き出す」は簡易履歴の「いまの状態」と、実害のある保存先の警告の浮き札の 2 か所(同じ字・同じ押し先)
  'export-archive': ['バックアップ', 'バックアップを書き出す', 'バックアップを書き出す'],
  /**
   * ⚠ **2026-09-25 に一旦戻した**(#1046 追跡調査)── フル smoke で
   *   3 つの帯(上の作る帯 / 左下の取り込む・添付 / 2 ペインの操作行)が詰まって
   *   折り返すことが分かった。⚠ **#1054 段②で図案だけの均一なタイルへ作り直した**
   *   ので、字の長さでは折り返さなくなったが、**タイルの見た目の字はそのまま**
   *   (見た目だけ隠す ── 読み上げ・`textContent`・このマニュアル突合はそのまま読む)。
   */
  'import-file': ['取り込む'],
  /**
   * 🔴 **合成メニュー(▼)にも同じ操作の項目がある**(#1054 段②)── 帯のタイルは
   *   図案だけになったので、`▼` を開くと**その帯の道具も名前つきで選べる**。
   *   ⚠ **等値**で見る ── 一方だけ改名する変異が生き残らないように。
   */
  // ⚠ 2026-11-22(実機の文言の崩れ。user 指示): 合成メニューの下段も名詞にそろえた ── 帯とメニューで同じ字が 2 つ
  'attach-file': ['添付', '添付'],
} as const;

/**
 * 🔴 **選ぶもの**(`<select>` の option)も同じ規律で pin する。
 * ボタンだけ見ていると、種類の改名がマニュアルとずれても気づかない。
 */
const EXPECTED_OPTIONS = {
  'create-kind': ['ノート', 'ログ', '表', 'フォルダ', 'スマートフォルダ', 'テンプレート'],
} as const;

describe('マニュアルと実装の突合', () => {
  /**
   * 🔴 **左の探す欄の字は、マニュアルにそのまま出ていること**(#852)。
   *
   * ⚠ 2026-09-13 にこの字を変えたとき、**既存の 4 つの門は 1 つも鳴らなかった**
   *   ── マニュアルの「欄には『探す』と出ています」が**その瞬間に嘘**になったのに、
   *   誰も止めなかった。🔑 この検査はその穴を塞ぐ。
   * ⚠ **字を決め打ちしない** ── source から引いた実物を探すので、次に変える人は
   *   **画面とマニュアルの両方**を直すことになる(片方だけ直せば落ちる)。
   */
  it('🔴 左の探す欄の字が、マニュアルに出ている', () => {
    expect(ENTRY_FILTER_PLACEHOLDER, '欄の字を source から引けていない(空振り)').toBeTruthy();
    expect(
      MANUAL,
      `マニュアルが左の欄の字(${ENTRY_FILTER_PLACEHOLDER})を引いていない ── 画面の字を変えたら、ここも直す`,
    ).toContain(ENTRY_FILTER_PLACEHOLDER!);
  });

  it.each(Object.entries(EXPECTED_LABELS))(
    '🔴 %s のボタン文言が pin と一致し、マニュアルにも在る',
    (action, expected) => {
      const labels = buttonLabels(action);
      // ⚠ **等値**で見る(包含だと足したものが素通りする)
      expect(labels).toEqual([...expected]);
      for (const label of labels) {
        expect(MANUAL, `マニュアルに「${label}」の説明が無い`).toContain(`**${label}**`);
      }
    },
  );

  it.each(Object.entries(EXPECTED_OPTIONS))(
    '🔴 %s の選択肢が pin と一致し、マニュアルにも在る',
    (field, expected) => {
      const sel = root.querySelector(`[data-pkc-field="${field}"]`);
      const labels = [...(sel?.querySelectorAll('option') ?? [])].map(
        (o) => o.textContent ?? '',
      );
      expect(labels).toEqual([...expected]);
      for (const label of labels) {
        expect(MANUAL, `マニュアルに「${label}」の説明が無い`).toContain(`**${label}**`);
      }
    },
  );

  it('🔴 封印中のものは導線に出ない(user 指示 2026-08-03)', () => {
    // ⚠ 「消した」ではなく「畳んだ」ので、**戻せる形**であることも一緒に見る
    for (const view of SEALED_VIEWS) {
      expect(
        root.querySelector(`[data-pkc-view="${view}"]`),
        `封印したはずの ${view} が導線に出ている`,
      ).toBeNull();
    }
    for (const archetype of SEALED_ARCHETYPES) {
      const opts = [...root.querySelectorAll('[data-pkc-field="create-kind"] option')];
      expect(
        opts.some((o) => (o as HTMLOptionElement).value === archetype),
        `封印したはずの ${archetype} が作成の選択肢に出ている`,
      ).toBe(false);
    }
  });

  it('🔴 配色の選択肢が CSS の定義と 1 対 1 である', () => {
    // ⚠ 片方だけ増やしても壊れない ── 選べるのに CSS が無い(素の色が出る)/
    // CSS はあるのに選べない(死んだ規則)の両方を落とす
    const css = readFileSync('src/styles/tokens.css', 'utf-8');
    const inCss = new Set(
      [...css.matchAll(/\[data-pkc-theme='([a-z-]+)'\]/g)].map((m) => m[1]!),
    );
    const offered = THEMES.map((t) => t.id);
    expect([...offered].sort()).toEqual([...inCss].sort());
  });

  /**
   * 🔴 **紙面の選択肢と読み幅が、マニュアルと一致する**(2026-08-08)。
   *
   * ⚠ 変異試験で**名前の書き換えが 1 巡目に生き延びた** ── 設定画面の選択肢は
   * `PAGE_FORMATS` から作るので、表を書き換えると画面もマニュアル**以外**は
   * 一緒に動いてしまい、どの検査も鳴らない。user が読むのはマニュアルなので、
   * **画面の名前とマニュアルの名前が食い違う**のが実害である。
   * ⚠ 数字(読み幅)も pin する ── 「数字は真っ先に腐る」(履歴の保持件数と同じ)。
   */
  it('🔴 紙面の選択肢と読み幅がマニュアルと一致する', () => {
    expect(PAGE_FORMATS.length, '紙面が 1 つも無い(この検査は空振り)').toBeGreaterThan(4);
    for (const f of PAGE_FORMATS) {
      expect(MANUAL, `マニュアルに紙面「${f.label}」が無い`).toContain(`**${f.label}**`);
      if (f.readWidth.endsWith('rem')) {
        /**
         * ⚠ **行を特定して見る**(2026-08-08 のレビューで判明)。`toContain` で
         * 文書全体を見ると、**別の行が満たしてしまう** ── `62rem` は A4 横と
         * A3 縦の 2 行にあるので、A3 縦の値を 42rem に書き換える変異が
         * A4 横の行に救われて生き延びた。「マニュアルだけが嘘になる」型は、
         * この検査の存在理由そのものである。
         */
        const row = MANUAL.split('\n').find(
          (l) => l.startsWith('|') && l.includes(`**${f.label}**`),
        );
        expect(row, `マニュアルに紙面「${f.label}」の行が無い`).toBeDefined();
        expect(row!, `マニュアルの ${f.label} の読み幅が ${f.readWidth} でない`).toContain(
          f.readWidth,
        );
      }
    }
    // ⚠ cap を外す形式は**そう書いてある**こと(数字が無いので言葉で確かめる)
    expect(MANUAL, 'マニュアルに「上限なし」の説明が無い').toContain('**上限なし**');
  });

  /**
   * 🔴 **編集の仕方の選択肢が、マニュアルと一致する**(#104 第 2 弾)。
   * label は設定画面が `EDITOR_MODES` から作るので、名前を変えると
   * マニュアルだけが嘘になる ── 紙面と同じ型の pin。
   */
  it('🔴 編集の仕方の選択肢がマニュアルと一致する', () => {
    expect(EDITOR_MODES.length, '編集の仕方が 1 つも無い(この検査は空振り)').toBe(3);
    for (const m of EDITOR_MODES) {
      expect(MANUAL, `マニュアルに編集の仕方「${m.label}」が無い`).toContain(`**${m.label}**`);
    }
  });

  it('🔴 描画できる fence 言語が一致する', () => {
    expect(RENDERABLE_FENCE_LANGS.size).toBeGreaterThan(0);
    for (const lang of RENDERABLE_FENCE_LANGS) {
      expect(MANUAL, `マニュアルに fence \`${lang}\` の説明が無い`).toContain(`\`${lang}\``);
    }
  });

  it('受け取れる markdown の拡張子が一致する', () => {
    for (const ext of MARKDOWN_EXTENSIONS) {
      expect(MANUAL).toContain(`\`${ext}\``);
    }
  });

  it('履歴の保持件数が一致する(数字は真っ先に腐る)', () => {
    expect(MANUAL).toContain(`最新 ${REVISION_KEEP_LATEST} 件`);
  });

  it('🔴 書き出すファイルの拡張子が一致する', () => {
    // ⚠ 「どれがバックアップか」を取り違えると、**戻せない形を保存し続ける**
    const src = readFileSync('src/adapter/ui/actions/export-archive.ts', 'utf-8');
    for (const ext of ['.md.zip', '.html']) {
      expect(MANUAL, `マニュアルに ${ext} が無い`).toContain(ext);
    }
    expect(src, '実装が .html を作らない').toContain('}.html`');
    /**
     * 🔴 `.md.zip` の末尾は `archive-kind.ts` の `MARKDOWN_EXPORT_SUFFIX` から引く(#2244)。
     * ⚠ ドロップ・貼り付けの取り込み側(`binder.ts`)も同じ定数で見分けるので、
     *   書き出す側の名前と取り込む側の判定が別々にずれない。
     */
    expect(src, '実装が .md.zip を作らない').toContain('${MARKDOWN_EXPORT_SUFFIX}`');
    /**
     * 🔴 **アーカイブの末尾は `archive-kind.ts` から引く**(#1017 段④b)。
     * ⚠ `export-archive.ts` は `archiveFileName()` を呼ぶだけで、末尾の
     *   文字列そのものはもう持たない ── file 名指しで `.pkc3.zip` を
     *   探すと空振りする(CLAUDE.md §1「救い手が変わっただけ」)。
     */
    const kindSrc = readFileSync('src/features/export/archive-kind.ts', 'utf-8');
    expect(kindSrc, 'archive-kind.ts の MARKDOWN_EXPORT_SUFFIX が .md.zip でない').toContain(
      "export const MARKDOWN_EXPORT_SUFFIX = '.md.zip';",
    );
    for (const ext of ['.pkc3-full.zip', '.pkc3-notes.zip', '.pkc3-part.zip', '.pkc3.zip']) {
      expect(kindSrc, `archive-kind.ts が ${ext} を持たない`).toContain(ext);
      expect(MANUAL, `マニュアルに ${ext} が無い`).toContain(ext);
    }
  });

  /**
   * 🔴 **張り方の綴りに依らず「受けている」を拾う**(#876、2026-09-13)。
   *
   * ⚠ 直す前は `addEventListener('drop'` の**字だけ**を見ていた ── #876 で
   *   `bindActions` が **`listen(root, 'drop', …)` 経由**へ変わった瞬間、
   *   「受ける実装が無い」と落ちた(**製品は無傷**。落ちたのは計器のほうである)。
   * 🔑 CLAUDE.md §10「器を替えたら、読み取れる値が変わる」の、**検査側**の顔。
   *   だから**両方の綴り**を受ける ── 次に張り方が変わったら、ここへ 1 つ足す。
   */
  const registers = (type: string): RegExp =>
    new RegExp(`(?:addEventListener\\(\\s*|listen\\(\\s*[\\w.]+,\\s*)['"]${type}['"]`);

  it('🔴 ドラッグ&ドロップの記述が実態と合う(#250 で受けるようになった)', () => {
    // ⚠ 2026-08-18 まで「**受けません**」と書いてあり、この test がそれを pin して
    // いた ── #250 で drop を足した瞬間に落ちて気づけた。**同じ向きのまま裏返す**:
    // 今度は「受ける実装が消えたら」落ちる(マニュアルが嘘になる側で鳴る)。
    // ⚠ **src 全体**を見る(round-2 review L-4)── `binder.ts` だけを見ていると、
    // 別 file へ移したときに緑のまま嘘になる
    // ⚠ **`codeOnly` を通す**(2026-08-18、着地前レビュー)── 向きを裏返した
    //   ことで、この検査は「**在る**」ことの主張になった。注釈で満たされると
    //   `root.addEventListener('drop', …)` を**コメントアウトしても緑**になる
    //   (この file の `codeOnly` の docstring がまさにそう戒めている)
    const receivers = srcFiles().filter((f) =>
      registers('drop').test(codeOnly(readFileSync(f, 'utf-8'))),
    );
    expect(receivers, 'drop を受ける実装が無い ── マニュアルの記述が嘘になる').not.toEqual([]);
    // ⚠ `dragover` を止めないと `drop` は**来ない** ── 片方だけでは動かない
    const over = srcFiles().filter((f) =>
      registers('dragover').test(codeOnly(readFileSync(f, 'utf-8'))),
    );
    expect(over, 'dragover を受けていない ── drop は来ない').not.toEqual([]);
    expect(MANUAL).toContain('ドラッグ&ドロップでも入ります');
    expect(MANUAL, '「受けません」が残っている').not.toContain('ドラッグ&ドロップは受けません');
  });

  it('🔴 スクショの貼付の記述が実態と合う(#250)', () => {
    // ⚠ 「貼れます」はマニュアルの**約束**なので、受け口が消えたら嘘になる
    const receivers = srcFiles().filter((f) =>
      registers('paste').test(codeOnly(readFileSync(f, 'utf-8'))),
    );
    expect(receivers, '貼付を受ける実装が無い').not.toEqual([]);
    expect(MANUAL, 'マニュアルに貼付の導線が無い').toContain('`Ctrl+V`');
    expect(MANUAL).toContain('スクリーンショットをそのまま貼れます');
  });

  it('🔴 主要な導線を畳まない(業務画面の作法)', () => {
    // user 指示 2026-08-03「シンプルかつ高機能」── 主要な導線を `<details>` へ
    // 畳むと「どこにあるか探す」手間が増える。⚠ 以前は
    // `取り込む▾ 書き出す▾ 整理▾ 表示▾` と畳んでいた(その形へ戻ったら落とす)
    expect(root.querySelectorAll('details').length, '導線が畳まれている').toBe(0);
    for (const action of COLLECTION_COMMANDS.map((c) => c.action)) {
      const el = root.querySelector(`[data-pkc-action="${action}"]`);
      expect(el, `${action} が見当たらない`).not.toBeNull();
      expect(el?.closest('[hidden]'), `${action} が隠れている`).toBeNull();
    }
    // 🔴 **移した先でも畳まれていない**(#239)── user 指示 2026-08-17 で
    //    低頻度の 3 つは設定へ逃がしたが、それは「畳む」ではない。
    //    ⚠ ここを見ないと、`SETTINGS_COMMANDS` を空にしても上のループが通るので
    //    **動線が丸ごと消えても全緑**になる(受け手だけが残るので dead-action 検査も鳴らない)
    const commands = buildSettingsCommands();
    expect(commands.querySelectorAll('details').length, '設定側で畳まれている').toBe(0);
    for (const action of SETTINGS_COMMANDS.map((c) => c.action)) {
      expect(
        commands.querySelector(`[data-pkc-action="${action}"]`),
        `${action} が設定の面にも無い`,
      ).not.toBeNull();
    }
  });

  /**
   * 🔴 **設定へ逃がした操作の文言**(#239)。
   *
   * ⚠ `buildShell` を見る上の突合には**もう掛からない** ──
   * 改名しても全緑で通り、マニュアルだけが嘘になる(Office 一式の節と同じ形)。
   * 🔑 **実際に描いたボタン**と突き合わせる(ソースを grep しない)。
   *
   * ⚠ **書き出し 4 つ(閲覧用 HTML / 1 ファイルの HTML / Markdown / 構成をコピー)は
   *   ここに無い**(2026-09-21、#1017 段④a)── 右のペイン(何も選んでいないとき)へ移った。
   *   その 4 つは下の「コレクションを選んでいるとき」の it が見る。
   */
  it('🔴 設定へ逃がした操作が pin と一致し、マニュアルにも在る', () => {
    const commands = buildSettingsCommands();
    const labels = [...commands.querySelectorAll('button')].map(
      (b) => b.querySelector('[data-pkc-field="label"]')?.textContent ?? b.textContent ?? '',
    );
    /**
     * 🔴 **2026-09-21(#1017 段③-1)に「保存領域」の型で並べ直した**
     * (`docs/development/ui-total-design-2026-09.md` §3.2)。
     * ⚠ `buildSettingsCommands()` はいま「保存領域」の 3 つの h4 だけを組む ──
     *   「設定の持ち出し」(旧「設定を書き出す」「設定を適用」)は
     *   「システム → 設定」へ移り、この関数の返す物には無い。
     */
    // ⚠ **等値**で見る(包含だと足したものが素通りする)
    expect(labels).toEqual([
      // 🔴 何が容量を食っているか(#415)── 片づけの**前**(どれが重いか分からないと片づけられない)
      '容量を調べる',
      '使われていない添付を消す',
      // 🔴 保存領域を縮める(#999)── 片づけの**隣**。字は `features/storage/vacuum.ts` の `VACUUM_LABEL`
      '縮める',
      // 🔴 ワークスペース(#1455)── 保存領域の用事(器を分ける)。縮めるの**隣**。一覧の行のボタンは設定の中身が決まってから出る
      'ワークスペースを作る',
      /**
       * 🔴 **壊れたときの救出**(#971 段③)── 容量の**隣**に置く
       *   (「壊れた」と言われた人が最初に探すのは、この並びである)。
       * ⚠ **字を「調べる」にしない** ── 同じ面に**同じ字のボタンが 2 つ**並ぶと、
       *   user はどちらを押せばよいか読めない(この等値 pin が教えた ── 検査が正しい)。
       * 🔴 **2026-09-21(#1017 段③-1)に「壊れていないか調べる」から改名した**
       *   (`ui-total-design-2026-09.md` §6.1「評価語・脅し語を使わない」── 「壊れ」)。
       * 🔴 **2026-09-25(#1046 I)に「点検する」から「何を + どうする」へ再改名した**
       *   (user 裁定 2026-09-25)。
       */
      'ノートの保存データを確認する',
      /**
       * 🔴 **見出し「壊れて直らないときの、最後の手」を廃止し、押し口 1 つで
       *   開閉する箱にした**(2026-09-21、#1017 段③-1。評価語「最後の手」を含むため)。
       * 🔴 **2026-09-25(#1046 I)に「作り直す・初期化する を出す」から改名した**。
       */
      '作り直す・初期化するボタンを表示',
      /**
       * 🔴 **中身を残して、作り直す**(#1006、2026-09-18。user 裁定)。
       * ⚠ **捨てるの上**に置く ── 壊れた人がまず試すのはこちらだからである
       *   (逆に並べると、先に取り消せないほうを読む)。
       * 🔴 **2026-09-21(#1017 段③-1)に「中身を残して、作り直す」から改名した**
       *   (`ui-total-design-2026-09.md` §6.1)。
       * 🔴 **2026-09-25(#1046 I)に「作り直す」から「何を + どうする」へ再改名した**。
       */
      'ノートの保存データを作り直す',
      /**
       * 🔴 **入れ物ごと捨てる**(#986 段③、2026-09-16。user 裁定)。
       * 🔴 **2026-09-21(#1017 段③-1)に「中身を捨てる」から改名した**(同上 §6.1)。
       * 🔴 **2026-09-25(#1046 I)に「初期化する」から「何を + どうする」へ再改名した**。
       */
      'ノートの保存データを初期化する',
    ]);
    for (const label of labels) {
      expect(MANUAL, `マニュアルに「${label}」の説明が無い`).toContain(`**${label}**`);
    }
  });

  /**
   * 🔴 **コレクション全体の書き出し 4 つ**(2026-09-21、#1017 段④a)。
   *
   * 「何も選んでいない = コレクションを選んでいる」右の列(情報ペイン)へ
   * `docs/development/ui-total-design-2026-09.md` §4.3 の裁定で移した。
   * ⚠ `buildShell` だけでは描かれない(`InspectorRenderer.render` が要る)ので、
   *   専用に組んで見る(`tests/adapter/collection-pane.test.ts` と同じ作法)。
   */
  it('🔴 コレクション面の書き出し 4 つが pin と一致し、マニュアルにも在る', () => {
    const el = document.createElement('div');
    document.body.append(el);
    const inspector = new InspectorRenderer(buildShell(el).inspector);
    inspector.render(initialState);
    const pane = el.querySelector('[data-pkc-field="collection-pane"]')!;
    const labels = [...pane.querySelectorAll('button')].map(
      (b) => b.querySelector('[data-pkc-field="label"]')?.textContent ?? b.textContent ?? '',
    );
    // ⚠ **等値**で見る(包含だと足したものが素通りする)
    expect(labels).toEqual([
      // 🔴 書き出し系は「書き出す ▾」1 つに畳んだ(#1029 / #501。2026-11-03)── 以下の 5 つは一覧の項目の元(隠した器に残る)
      // 🔴 #2177 段 2: ▾ は字ではなくアイコン(`menuCaret`)── 器の中の字は名前だけ
      '書き出す',
      '閲覧用 HTML で書き出す',
      // 🔴 配布パッケージ(#2098 後半)── 閲覧用 HTML の隣(どちらも読むだけの形。こちらは複数のノートとツールを zip に)
      '配布パッケージで書き出す',
      // 🔴 PKC3 入り HTML(#400 段④。2026-10-06 に「1 ファイルの HTML」から改名)── **読むだけの隣**に置く。
      //    同じ「HTML」なので、離すと user が違いに気づけない
      'PKC3 入り HTML で書き出す',
      // 🔴 PKC2 の HTML で書き出す(台帳 #1416)── PKC3 入り HTML の隣。元にする PKC2 の HTML を選んで書き出す
      'PKC2 の HTML で書き出す',
      'Markdown で書き出す',
      // 🔴 #2000 段 2: 端末間の同期の入口(設定「端末間の同期」がオンのときだけ「書き出す ▾」に出る。元のボタンは隠した器に常に在る)
      '差分を書き出す',
      '差分を書き出す(全件)',
      // 🔴 #2001 段 1: 根で見えるのは「バックアップ」「その他 ▾」。「構成をコピー」「整理案を適用」は「その他 ▾」の元(隠した器)
      '構成をコピー',
      /**
       * 🔴 **整理案を適用(#1017 段④b)** ── 「構成をコピー」の**後半**なので
       *   同じ面に置く(設定の中から移した)。押すと貼り付け欄が開き
       *   (`toggle-plan-apply`)、貼った後に押す提出ボタンが「この整理案を適用」
       *   (`apply-plan`)── **2 つのボタンで 1 つの用事**である。
       */
      '整理案を適用',
      'バックアップ',
      // 🔴 #2177 段 2: 「その他」はアイコン(⋯)だけ(名前は器の中に残して見た目だけ隠す)
      'その他',
      'この整理案を適用',
    ]);
    // ⚠ 畳んでいないこと(user 指示 2026-08-03「主要な導線を畳まない」)。
    //   ⚠ 貼り付け欄は `hidden` の div(`<details>` ではない)なので、
    //   この検査には当たらない ── `tests/adapter/plan-apply.test.ts` /
    //   `tests/smoke/collection-pane.smoke.spec.ts` が「押すと開く」を見る
    expect(pane.querySelectorAll('details')).toHaveLength(0);
    // 🔴 #2177 段 2: 一覧が開くボタン(小さな ▾ のアイコン `menu-caret` を持つ)は、マニュアルでは「名前 ▾」と書く(段 0 の「コピー ▾」と同じ書き方)
    const caret = new Set(
      [...pane.querySelectorAll('button')]
        .filter((b) => b.querySelector('[data-pkc-field="menu-caret"]') !== null)
        .map((b) => b.querySelector('[data-pkc-field="label"]')?.textContent ?? ''),
    );
    expect([...caret], '一覧が開く「書き出す」に ▾ のアイコンが無い').toEqual(['書き出す']);
    for (const label of labels) {
      const written = caret.has(label) ? `${label} ▾` : label;
      expect(MANUAL, `マニュアルに「${written}」の説明が無い`).toContain(`**${written}**`);
    }
  });

  it('🔴 本文まわり / 情報ペインのボタン文言が pin と一致し、マニュアルにも在る', () => {
    // ⚠ `buildShell` だけを見ていたので、`detail.ts` の文言は**1 つも縛られて
    // いなかった**(round-2 review M-7)── マニュアルは実際に 2 件間違えていた。
    // 🔑 P8 で**置き場所が変わった** ── 本文の上には「編集」だけを残し、
    // entry に対する操作(書き出す / 履歴 / 削除)は右の情報ペインへ移した
    // ⚠ 図案つきボタンは `iconButton(action, label)` で作る ── 文言はその第 2 引数
    const detail = readFileSync('src/adapter/ui/render/detail.ts', 'utf-8');
    // 🔴 #2177 段 1: 編集の主のボタンの見える字は「保存」(2 字・どの幅でも出す)。名前(aria-label)は「編集を保存する」
    for (const label of ['保存', '編集をやめる']) {
      expect(detail, `本文まわりから「${label}」が消えた`).toContain(`iconButton('${label === '保存' ? 'commit-edit' : 'cancel-edit'}', '${label}')`);
    }
    const icons = readFileSync('src/adapter/ui/render/icons.ts', 'utf-8');
    expect(icons, '「保存」の名前(aria-label)の正本が消えた').toContain("COMMIT_EDIT_NAME = '編集を保存する'");
    expect(detail, '「保存」に名前(aria-label)を付けていない').toContain("commit.setAttribute('aria-label', COMMIT_EDIT_NAME)");
    // 🔑 #2177 段 0 ── 読むバーの主のボタンは、見える字が「編集」、名前(`aria-label`)が
    //   「ノートを編集する」。⚠ 以前は `, 'ノートを編集する')` の 1 本で見ていたので、
    //   見える字を変えても `setAttribute('aria-label', …)` の行に当たって通っていた
    expect(detail, '読むバーの「編集」が消えた').toContain("iconButton('start-edit', '編集')");
    expect(detail, '「編集」の名前(aria-label)が消えた').toContain("setAttribute('aria-label', 'ノートを編集する')");
    expect(MANUAL, 'マニュアルに読むバーの「編集」の説明が無い').toMatch(/上のバーの \*\*編集\*\*/);
    // 🔴 **追記は本文の上に無い**(P8 段⑧)── 段⑥ ではここに置いたが、
    // 「編集に入って末尾へ飛ぶ」形は追記型の意味を成していなかった。
    // 追記は編集画面を通らない別の器が持つ(`append-box.ts`)
    expect(detail, '追記が本文の上に戻っている').not.toContain(", '追記')");
    const box = readFileSync('src/adapter/ui/render/append-box.ts', 'utf-8');
    expect(box, '追記の導線が消えた').toContain("'追記'");
    // ⚠ ロックの出口も pin する ── 無くなると「永久に追記できない」が作れる
    // 🔴 字は中央の帯と同じ「保存 / キャンセル」(#716 ── 直す前は「保存して解放 / 編集を破棄」)
    // 🔴 #1982 段 3: 保存 / やめるは中央の帯(題名の隣)の 1 か所だけ ── 追記欄の下の帯には置かない(強制解放だけ残る)
    for (const label of ['保存', '編集をやめる']) {
      expect(box, `追記欄に「${label}」が戻っている(出口は上の帯の 1 か所)`).not.toContain(`'${label}'`);
      expect(MANUAL, `マニュアルに「${label}」が無い`).toContain(`**${label}**`);
    }
    expect(box, 'ロックの出口「書き込みを打ち切る」が消えた').toContain("'書き込みを打ち切る'");
    expect(MANUAL, 'マニュアルに「書き込みを打ち切る」が無い').toContain('**書き込みを打ち切る**');
    expect(detail, '復元が消えた').toContain("textContent = 'この版に戻す'");
    const inspector = readFileSync('src/adapter/ui/render/inspector.ts', 'utf-8');
    /**
     * ⚠ **字の在り処が変わった**(2026-08-27、#426 段①)── これらは
     * 右クリックのメニューにも出るので、**`features/entry-actions.ts` が字の正本**に
     * なった(情報ペインはそこから引く)。
     * 🔑 **見たいこと自体は変わっていない**:「情報ペインにこのボタンが在り、
     *   同じ字がマニュアルにも在る」。⚠ だから**正本の側で字を確かめ**、
     *   情報ペインは**その操作を出していること**で見る。
     */
    /**
     * ⚠ **`export-entry` の字は「このノートをバックアップ」へ改名した**
     *   (#1046。動詞つきの規則)。
     */
    const ACTION_OF: Record<string, string> = {
      'このノートをバックアップ': 'export-entry',
      履歴を開く: 'show-history',
      ゴミ箱へ移す: 'delete-entry',
    };
    for (const label of ['このノートをバックアップ', '履歴を開く', 'ゴミ箱へ移す']) {
      const action = ACTION_OF[label]!;
      expect(ENTRY_ACTION_LABELS[action], `字の正本から「${label}」が消えた`).toBe(label);
      /**
       * 🔴 **引き方は 2 通り**(#1029 段 C で `entryBtn()` に寄せた)。
       * ⚠ 字面 1 通りだけを見ると、**表から引く形に寄せた日に落ちる** ──
       *   落ちる理由は「情報ペインから消えた」ではなく「引き方が変わった」で、
       *   **文言が的を外す**(CLAUDE.md §1「主張そのものが成り立たない」)。
       */
      const drawn =
        inspector.includes(`ENTRY_ACTION_LABELS['${action}']`) ||
        inspector.includes(`entryBtn('${action}')`);
      expect(drawn, `情報ペインから「${label}」が消えた`).toBe(true);
    }
    // ⚠ **2 か所に同じボタンを出さない**(押す場所が定まらなくなる)
    for (const label of ['ゴミ箱へ移す', '履歴を開く']) {
      expect(detail, `「${label}」が本文の上にも残っている`).not.toContain(`, '${label}')`);
    }
    for (const label of ['ノートを編集する', '保存', '編集をやめる', '全文を編集', '履歴を開く', 'このノートをバックアップ']) {
      expect(MANUAL, `マニュアルに「${label}」が無い`).toContain(`**${label}**`);
    }
    // 🔴 「追記」は短い字で、マニュアルのどこにでも出る(付箋の「追記」・操作を探すの一覧)── 全体で見ると
    //   追記欄の節から消えても他の節に満たされる(§1.3)。だから**追記欄の節だけ**を切り出して見る。
    //   🔑 見出しの名前ではなく**本文の 1 文**で節を探す(章立てを組み替えて見出しが変わっても同じ節を拾う)
    const APPEND_PHRASE = 'と丸い **追記を送信** が並びます';
    //   ⚠ 探した字を同じ節に「在る」と読むのは自己充足になる ── ①字がマニュアルにちょうど 1 回だけ在ること
    //   ②その節が追記欄の節であることを、別の事実(**追記先** と `Enter` で追記する説明、**元に戻す**)で縛る
    expect(occurrences(MANUAL, APPEND_PHRASE), '追記ボタンの説明文が 1 か所でない(節を特定できない)').toBe(1);
    const appendSection = sectionContaining(MANUAL, APPEND_PHRASE);
    expect(appendSection, 'マニュアルに追記欄の節が無い(空振り)').not.toBeNull();
    expect(appendSection!, '追記欄の節に **追記先** の説明が無い(別の節を拾っている)').toContain('**追記先**');
    expect(appendSection!, '追記欄の節に Enter で追記する説明が無い(別の節を拾っている)').toContain('+ `Enter`');
    // 🔑 #2170 段 1: 送信は円形のアイコンだけのボタン ── 画面に出る名前(`aria-label` / 説明の頭)は「追記を送信」
    expect(appendSection!, '追記欄の節に、ボタン **追記を送信** の説明が無い').toContain('と丸い **追記を送信** が並びます');
    expect(box, '送信ボタンの名前がマニュアルと食い違う').toContain("'追記を送信'");
    expect(appendSection!, '追記欄の節に **元に戻す** の説明が無い').toContain('**元に戻す**');
  });

  it('🔴 書式バーの文言が表と 1 対 1 で、マニュアルにも在る', () => {
    // ⚠ **描いたボタン**と突き合わせる(`FORMAT_OPS` を 2 回読んでも何も
    // 分からない)── 表に足してボタンを出し忘れる / 出したのに表から漏れる、
    // どちらも落ちる
    const bar = buildFormatBar();
    // ⚠ 突き合わせ先は **`BAR_FORMAT_OPS`**(#425 段②-a)── 帯に出さない 4 つは
    //    `tests/adapter/format-append.test.ts` の「鍵から引ける」が守る
    // 🔴 #2177 段 1: 狭い画面の「…」(開くと帯が折り返す)はやめた ── 幅で「その他」の一覧へ回す。末尾は字数の枠(ボタンではない)
    expect(bar.querySelector('[data-pkc-field="format-more"]'), '「…」が戻っている').toBeNull();
    expect(bar.lastElementChild?.getAttribute('data-pkc-field'), '帯の末尾は字数の枠').toBe('edit-stats');
    const labels = [...bar.querySelectorAll('button')].map(
      (b) => b.querySelector('[data-pkc-field="label"]')?.textContent ?? '',
    );
    /**
     * ⚠ **書式そのもの以外も乗っている**(2026-08-15 / 2026-08-23 / 2026-08-25)──
     * 置換の切替(user 指示「中央の上を潰しすぎ」)、日付を入れる道具
     * (user 指示 2026-08-23「日付と時刻を簡単に入力できる…ツール」)、
     * 雛形の一覧(#196 段②-b ── 短縮語を覚えていない人の唯一の入口)。
     * ⚠ **どれも `FORMAT_OPS` には入れない** ── あちらは「その場で字を変える
     *   純関数」の表で、こちらは**先に聞く**(帯 / ダイアログが挟まる)。
     *   混ぜると「押したら何が起きるか」が表から読めなくなる。
     * ⚠ 等値で pin したままにする ── 増えたら**ここが落ちる**のが正しい
     *   (黙って増える帯にしない)。この等値は 2026-08-25 に実際に
     *   「1 つ増えた」を **2 度**捕まえた(雛形 / **番号**)。
     * ⚠ **番号**(#396)も `FORMAT_OPS` には入れない ── あちらは
     *   「その場で字を変える純関数」の表だが、こちらは**本文全体**を
     *   書き換える 1 手であって、選択に当てる書式ではない。
     */
    /**
     * ⚠ 2026-08-26 に **ノート**(#427 段②)が増えた ── 別のノートを題名で
     *   探してリンクを入れる。⚠ これも `FORMAT_OPS` には入れない
     *   (日付・雛形と同じく**先に聞く**)。
     */
    /**
     * 🔴 2026-09-04(#528 案 B)に **図** が `FORMAT_OPS` の帯から外れ、**表の隣に
     *   同じ字で**戻った ── 押すと 5 種の一覧が出る(先に聞く)ので、日付・雛形と同じ側。
     * ⚠ 置き場は変わっていない(表の直後)── ここで**位置ごと** pin する。
     *   末尾へ足す形だと、表とコードブロックの間に在ったボタンが 1 つ右へ飛ぶ
     *   (「同じものが常に同じ場所にある」を黙って崩す)。
     */
    /**
     * 🔴 #1982 段 3: 並びと「その他 ▾」の中身は `format-bar-layout.ts` が正本。**帯の並びは、直接出す塊 → 「その他 ▾」→ 隠した元(一覧の項目)**。
     * ⚠ 字は表(`BAR_FORMAT_OPS`)と道具の登録(`formatToolLabel`)から引き直し、描いた帯と等値で突き合わせる(書き写さない)。
     */
    /**
     * 🔴 v4.0 Phase 1 / PR-04: ▾ の一覧(文字色 / 配置)の元が「その他 ▾」の元の後ろに並ぶ。▾ と見本の字も描く側の表から引く。
     */
    const labelOfItem = (i: BarItem): string =>
      'op' in i
        ? BAR_FORMAT_OPS.find((o) => o.op === i.op)!.label
        : 'action' in i
          ? formatToolLabel(i.action)!
          : 'menu' in i
            ? formatMenuLabel(i.menu)
            : colorLabel(i.color);
    expect(labels).toEqual([
      ...visibleBarItems().map(labelOfItem),
      FORMAT_MORE_MENU_LABEL,
      ...moreBarItems().map(labelOfItem),
      ...menuBarItems().map(labelOfItem),
    ]);
    // 🔴 #2177 段 1: ▾ は字ではなくアイコン(器の中の字は名前だけ)。「ページ設定」は「その他」の一覧の末尾(「ページ設定…」)
    for (const l of ['取り消し線', '下線', 'ハイライト', '文字色', '配置', 'ページ設定…', 'その他', '改ページ', '中央揃え', '字下げを増やす', '色を解除']) {
      expect(labels, `「${l}」が帯(▾ の一覧の元を含む)に無い`).toContain(l);
    }
    // 帯の「図」「日付」「置換」など、これまで直接出していた道具が 1 つも落ちていない(一覧の側へ移っただけ)
    for (const l of ['図を挿入', '日付を挿入', 'ノートリンクを挿入', '添付を挿入', 'テンプレートを挿入', 'アイコンを挿入', '番号を振り直す', '完了項目を末尾へ', 'ノート内を探す', '置換の欄を開く / 閉じる', '注意書き', 'この行を計算する']) {
      expect(labels, `「${l}」が帯(その他 ▾ の元を含む)から消えた`).toContain(l);
    }
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(MANUAL, `マニュアルに書式「${label}」の説明が無い`).toContain(`**${label}**`);
    }
    /**
     * 🔴 **帯に出さない記法も、マニュアルには載っている**(#425 段②-a)。
     * ⚠ 上の輪は**帯のボタン**しか回らないので、`onBar: false` を付けた瞬間に
     *   マニュアルの検査から**黙って外れる** ── そこを塞ぐ。
     */
    const offBar = FORMAT_OPS.filter((o) => o.onBar === false);
    expect(offBar.length, '帯に出さない記法が 1 つも無い(空振り)').toBeGreaterThan(0);
    for (const { label } of offBar) {
      expect(MANUAL, `マニュアルに「${label}」の説明が無い(帯に出ないので余計に要る)`)
        .toContain(`**${label}**`);
    }
  });

  /**
   * 🔴 **貼り付けの読み取り方の名前が、マニュアルと食い違わない**(#636)。
   *
   * ⚠ 直す前は **pin が 1 件も無かった** ── 実際に食い違っていた:設定画面は
   *   「ウェブページの形をそのまま(html の**囲み**)」、マニュアルは同じ字を
   *   逐語で引いた `#####` 見出しを持つのに、**どちらを直しても何も鳴らなかった**。
   * 🔑 書式パネル(上の輪)と同じ形で留める ── 選択肢を足した人が
   *   「マニュアルに書き忘れた」でそのまま出荷できないようにする。
   */
  it('🔴 貼り付けの読み取り方の名前が、マニュアルに在る', () => {
    expect(PASTE_SOURCES.length, '選択肢が 0 件(空振り)').toBeGreaterThan(0);
    for (const { label } of PASTE_SOURCES) {
      expect(MANUAL, `マニュアルに貼り付けの「${label}」の説明が無い`).toContain(`**${label}**`);
    }
  });

  /**
   * 🔴 **コードブロックが添付を読めなかったときの字が、マニュアルと 1 字も違わない**(#636)。
   *
   * ⚠ 直す前は pin が **0 件**で、実際に 1 件割れていた ── 製品は
   *   「`asset:` の後ろに添付の名前がありません」、マニュアルは「添付の ID が空です」。
   *   user は**画面に出た字でマニュアルを引く**ので、割れた瞬間に節ごと届かなくなる。
   * 🔑 期待値は**実装を呼んで作る**(字を test に書き写さない)── 書き写すと
   *   「同じ規則の 2 本目」になり、製品を直しても test は自分の綴りを守り続ける。
   * ⚠ 探すのは**その節の中だけ** ── マニュアル全体で探すと、別の章の散文に
   *   満たされる(CLAUDE.md §1)。
   */
  it('🔴 添付を読めなかったときの字が、マニュアルの節に在る', async () => {
    // ⚠ 実装が出す 5 通りを、実装から取る
    const parse2 = takeFenceAsset('asset:a asset:b');
    const parseEmpty = takeFenceAsset('asset:');
    const missing = await readFenceAssetText(async () => null, 'k');
    const notText = await readFenceAssetText(
      async () => ({ text: () => Promise.reject(new Error('x')) }) as unknown as Blob,
      'k',
    );
    const loadFail = await readFenceAssetText(async () => { throw new Error('x'); }, 'k');
    const whys = [
      loadFail.ok ? '' : loadFail.why,
      parse2.kind === 'invalid' ? parse2.why : '',
      parseEmpty.kind === 'invalid' ? parseEmpty.why : '',
      missing.ok ? '' : missing.why,
      notText.ok ? '' : notText.why,
    ];
    expect(whys.filter((w) => w !== ''), '実装から理由を 5 通り取れていない(空振り)').toHaveLength(5);
    // 🔑 節は見出しの名前ではなく**実装の出す字が載っている行**から探す(章立てを組み替えても同じ節を拾う)
    const section = sectionContaining(MANUAL, whys[0]!);
    expect(section, 'マニュアルに添付を読めなかったときの字を載せた節が無い(空振り)').not.toBeNull();

    // 🔴 **表の 1 列目と「丸ごと」突き合わせる**(変異試験 M5 が SURVIVED で教えた)。
    // ⚠ `toContain` だと**部分一致で救われる** ── 製品を「字として読めません」から
    //   「読めません」へ縮める変異は、マニュアルの長いほうに含まれるので通ってしまう。
    // ⚠ 集合で見るので「マニュアルにだけ在る行」も落とす(製品が出さない字を
    //   読ませない)。
    // ⚠ 節には表が 2 つある ── **理由の表だけ**を取る(見出し行から数える)
    const lines = section!.split('\n');
    const at = lines.findIndex((l) => l.startsWith('| 出る字 |'));
    expect(at, '節に「出る字」の表が無い(空振り)').toBeGreaterThanOrEqual(0);
    const listed: string[] = [];
    for (const line of lines.slice(at + 2)) {
      if (!line.startsWith('|')) break;
      listed.push(line.split('|')[1]!.trim());
    }
    expect(listed.length, '節に理由の表が無い(空振り)').toBeGreaterThan(0);
    expect([...listed].sort(), 'マニュアルの理由の表が、実装の出す字と一致しない').toEqual(
      [...whys].sort(),
    );
  });

  /**
   * 🔴 **user の言葉で引いて当たる**(#636 の user 報告そのもの)。
   *
   * > 「**マニュアルにコードフェンスにアセットを埋め込む方法が書いていない**」
   *
   * ⚠ 実際は 39 行書いてあったが、`アセット` が **0 件**で、画面に出る
   *   「コードブロック」も **0 件**だった ── **在るのに引けない**。
   * 🔑 ヘルプの探す欄は**見出しを結果として並べる**ので、見出しに両方入れておく。
   */
  it('🔴 添付を埋め込む節の見出しが、user の言葉で引ける', () => {
    // 🔑 見出しの正確な字には頼らない ── 3 語を**全部**含む見出しが 1 つ在ればよい
    const words = ['アセット', 'コードブロック', '埋め込'];
    const heading = scanHeadings(MANUAL).find((h) => words.every((w) => h.title.includes(w)));
    expect(
      heading,
      `「${words.join('」「')}」を全部含む見出しが無い ── user の言葉で探しても当たらない`,
    ).toBeTruthy();
  });

  /**
   * 🔴 **表が途中で切れていない**(#636 で 2 件見つかった)。
   *
   * 実害:段落のすぐ後ろに `|` の行が続くと、markdown はそれを**段落の続き**として
   * 出すので、**生の `|` が並んだ行**が画面に出る。実際に:
   * - ショートカットの表が ⚠ 段落で切れ、**左右のペインを畳む等 4 行**が生で出ていた
   * - 書き出しの一覧が **9 行**まるごと別の節(設定の読み込み)の末尾に落ちており、
   *   本体の表は **1 行**しか無かった
   * ⚠ どちらも「見出しは在るのに中身が届かない」── この issue の当の症状である。
   */
  it('🔴 マニュアルの表に、見出しから切れた行が 1 つも無い', () => {
    const lines = MANUAL.split('\n');
    let inFence = false;
    const stranded: string[] = [];
    for (const [i, line] of lines.entries()) {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence || !line.startsWith('|')) continue;
      if ((lines[i - 1] ?? '').startsWith('|')) continue;
      // 見出し行なら、次が区切り行(`|---|`)であるはず
      if (/^\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? '')) continue;
      stranded.push(`${i + 1}: ${line.slice(0, 60)}`);
    }
    expect(stranded, '表から切れた行がある(生の | が画面に出る)').toEqual([]);
    // ⚠ 囲みの開閉が釣り合っていないと、走査は**中身を本文と読み違える** ──
    //   そのまま緑になると「切れた行が無い」が別の理由で成立する(空振り)
    expect(inFence, '囲みの開閉が釣り合っていない(走査がずれている)').toBe(false);
  });

  it('🔴 図の書き出しが**生きている**(死んだコードに戻らない)', () => {
    // 🔴 `renderToSvg()` は書かれたまま**呼び出し元が 0 件**だった(P8 段⑦ で発覚)。
    // user 指示 2026-08-03 は「エクスポート**させるとき以外は** PNG」── つまり
    // 書き出しの導線が在る前提だったのに、無かった。⚠ 「関数が在るか」ではなく
    // **呼ばれているか**を見る(在るだけなら前も在った)
    // 🔴 **コメントを外してから探す**。素の grep は 1 巡目で
    // `mermaid-hydrate.ts` の説明文(「`renderToSvg()` は呼び出し元が 0 件だった」)
    // に救われ、**呼び出しを消しても緑**だった ── 救い手が自分の注釈だった。
    // 「それらしい文字列が在るか」ではなく「**コードとして呼ばれているか**」で書く
    const callers = srcFiles().filter((f) => {
      if (f.endsWith('mermaid-raster.ts')) return false; // 定義元は呼び出し元ではない
      return /\brenderToSvg\s*\(/.test(codeOnly(readFileSync(f, 'utf-8')));
    });
    expect(callers, '図をベクタで書き出す呼び出し元が無い').not.toEqual([]);
    // 導線の文言もマニュアルと突き合わせる
    const hydrate = readFileSync('src/adapter/ui/render/mermaid-hydrate.ts', 'utf-8');
    expect(hydrate, '保存の導線が消えた').toContain("'図を保存'");
    expect(MANUAL, 'マニュアルに「図を保存」が無い').toContain('**図を保存**');
  });

  it('🔴 「追記できる種類」がマニュアルと一致する', () => {
    // マニュアルは「**ノート** と **ログ** には **追記** があります」と書いている。
    // 🔴 ここは**もともと doc が先に嘘をついていた**箇所である ── マニュアルも
    // `textlog-flavor.ts` も「追記型」と書きながら、その UI は存在しなかった
    expect([...APPENDABLE_ARCHETYPES].sort()).toEqual(['text', 'textlog']);
    expect(MANUAL).toContain('**ノート** と **ログ** には、本文の下に **追記欄** が出ます');
  });

  /**
   * 🔴 **Office 一式の導線が、マニュアルと 1 対 1**(#88 / O6-a)。
   *
   * ⚠ この節は**設定の面にしか無い**ので、`buildShell` を見る上の検査には
   * 1 つも掛からない ── 改名しても全緑で通り、マニュアルだけが嘘になる。
   * 🔑 **実際に描いたボタン**と突き合わせる(ソースの文字列を grep しない)。
   */
  it('🔴 Office 一式の導線が pin と一致し、マニュアルにも在る', () => {
    const panel = buildOfficePackPanel(new OfficePackState());
    const labels = [...panel.root.querySelectorAll('button')].map((b) => b.textContent ?? '');
    // ⚠ **等値**で見る(包含だと足したものが素通りする)
    // ⚠ 「設定を初期化」は #634 で足した ── 一式の削除では Office の設定が消えないため
    expect(labels).toEqual([
      '配布元から取り込む',
      'ファイルから取り込む',
      // 台帳 #1852 束 T1(依頼 156 ②)── 取り込み中だけ出る「やめる」を足した(音声認識の部品の取り込みと揃える)
      '取り込みをやめる',
      'Office の一式を消す',
      'Office の設定を初期化',
    ]);
    for (const label of labels) {
      expect(MANUAL, `マニュアルに「${label}」の説明が無い`).toContain(`**${label}**`);
    }
    panel.dispose();
    /**
     * ⚠ **数字も pin する**(「数字は真っ先に腐る」)── 画面にも出る。
     * 🔴 **リテラルで書かない**(#702、2026-09-08)── 直す前はここが `'77MB'` を
     *   直書きしており、**実装の側と食い違ったまま両方緑**だった
     *   (実際に食い違っていた:画面 77MB / 実際に取る量 93MB)。
     * 🔑 実装の定数を見れば、片方だけ直したときに必ず落ちる(§7)。
     */
    expect(MANUAL, 'マニュアルに一式の大きさが無い').toContain(OFFICE_PACK_APPROX);
    /**
     * 🔴 **「1 か所でも正しければ緑」にしない**(2026-09-08、変異試験が SURVIVED で教えた)。
     *
     * ⚠ `toContain` だけだと、マニュアルの 5 か所のうち **1 つを古い数字に戻しても緑**である
     *   ── まさに #702 が起きた形(画面・マニュアル・README で数字が散っていた)。
     * 🔑 だから**食い違う数字が 1 つでも在れば落とす** ── 一式の話をしている行に
     *   `約 NNMB` が出たら、それは定数と同じでなければならない。
     * ⚠ 行に絞る(面へスコープする)── 別の話の MB(添付の上限 200MB など)に
     *   満たされない(CLAUDE.md §1「別の面の文字に満たされる」)。
     */
    const PACK_WORDS = /一式|ひとそろい|office|Office/u;
    const MB = /約\s*(\d+)\s*MB/gu;
    const wrong: string[] = [];
    for (const [name, text] of [
      ['マニュアル', MANUAL],
      ['README', readFileSync('README.md', 'utf-8')],
      ['画面(設定の Office)', readFileSync('src/adapter/ui/render/office-pack-panel.ts', 'utf-8')],
      ['画面(添付を開く)', readFileSync('src/features/office/office-entry.ts', 'utf-8')],
      [
        '画面(設置の失敗)',
        readFileSync('src/adapter/platform/office/office-pack-install.ts', 'utf-8'),
      ],
    ] as const) {
      for (const line of text.split('\n')) {
        if (!PACK_WORDS.test(line)) continue;
        for (const m of line.matchAll(MB)) {
          if (Number(m[1]) !== OFFICE_PACK_APPROX_MB) wrong.push(`${name}: ${line.trim().slice(0, 70)}`);
        }
      }
    }
    expect(
      wrong,
      `一式の大きさが実装(${OFFICE_PACK_APPROX})と食い違っている ── 数字は 1 か所(office-pack-size.ts)で決める`,
    ).toEqual([]);
    // ⚠ 空振り防止 ── 走査が当たっていること(0 件なら上は何も言わない)
    expect(
      [...MANUAL.matchAll(MB)].length,
      'マニュアルから「約 NNMB」を 1 つも拾えていない(空振り)',
    ).toBeGreaterThan(0);
  });

  it('🔴 更新の案内の文言が pin と一致し、マニュアルにも在る', () => {
    // round-2 review L-1: 「再読込」→「今すぐ更新」に改名しても全緑だった ──
    // 段⑥ の趣旨(腐ったら落ちる)がこの feature にだけ効いていなかった
    const el = document.createElement('section');
    showUpdateCard(el);
    const labels = [...el.querySelectorAll('button')].map((b) => b.textContent ?? '');
    expect(labels).toEqual(['新しいバージョンに切り替える', 'あとで切り替える']);
    for (const label of labels) {
      expect(MANUAL, `マニュアルに「${label}」が無い`).toContain(`**${label}**`);
    }
  });

  /**
   * 🔴 **マニュアルが「もう無い場所」を案内していないか**(2026-08-07)。
   *
   * 直す前、マニュアルは 2 か所で**実装より古い案内**をしていた:
   * ① 「**いちばん上の帯**の設定から開きます」── 上の帯は P10 で撤去済みで、
   *    設定ボタンは**左の列**に在る(`shell.ts:44-59`)
   * ② 「画面下の status に常に出ているのは**バージョン**だけ…マウスを載せると出ます」
   *    ── status は通常 **hidden**(`main.ts:262`)で、版は設定画面へ移動済み
   *
   * ⚠ どちらも既存の pin(下の 3 語句)の網に掛からず、**素通りしていた**。
   * 🔑 ヘルプ画面からマニュアルを見せる(P11)と、**この嘘が user に直接届く**。
   *   だから「もう存在しない場所の名前」を機械的に禁じる。
   */
  it('🔴 マニュアルが撤去済みの場所を案内していない', () => {
    const shell = readFileSync('src/adapter/ui/render/shell.ts', 'utf-8');
    // 前提(空振り防止): 上の帯は実装から本当に消えている
    expect(shell, '上の帯が復活した ── 下の禁止は前提を失っている').not.toContain(
      "createElement('header')",
    );
    // ⚠ **見出しも見る**(2026-08-08)。本文だけ直して**見出しを直し忘れて**いた ──
    //    「## 4. 上部のならび」が残っており、同じ腐りの対称の反対側だった
    for (const gone of ['いちばん上の帯', '上部の帯', '上の帯', '上部のならび']) {
      expect(MANUAL, `マニュアルが撤去済みの「${gone}」を案内している`).not.toContain(gone);
    }
    /**
     * ⚠ status は「知らせることがあるときだけ」出る面である。
     * 「常に出ている」と書くと、user は無い物を探す。
     */
    expect(MANUAL, 'status が常に出ていると書いてある').not.toContain('status に常に出ている');
  });

  /**
   * 🔴 **版がどこに出ているか、マニュアルと実装が一致する**(2026-08-07)。
   * ⚠ 版の在り処は 2 度動いている(status → 設定画面)。動くたびに案内が腐るので pin する。
   */
  /**
   * 🔴 **マニュアルは user が読むもの**(2026-08-08。同梱するので 1 行目から目に入る)。
   * ⚠ 書き手向けの指示・手書きの日付を置かない ── 前者は読み手に意味が無く、
   *   後者は**必ず腐る**(実際に「最終更新 2026-08-03」の後 3 回改訂されていた)。
   */
  it('🔴 マニュアルに書き手向けの前置きと手書きの日付が無い', () => {
    const head = MANUAL.slice(0, 400);
    expect(head, '書き手向けの指示が残っている').not.toContain('この doc は');
    expect(head, '手書きの日付が残っている(必ず腐る)').not.toMatch(/最終更新/);
  });

  /**
   * 🔴 **左の列のボタンとマニュアルの表が一致する**(2026-08-08)。
   * ⚠ 「フラグ」を足したとき §4-3 は書いたのに**要約の表を直し忘れて**いた。
   */
  it('🔴 左の列の導線が、マニュアルの表に全部載っている', () => {
    /**
     * ⚠ **実際に描かれたボタンを見る**(ソースの `label:` を正規表現で拾わない)。
     * 拾うと封印済みの語(`Todo` 等)まで当たって、**マニュアルに無い物を要求する**
     * ── 1 巡目で実際に踏んだ。観測点は「shell が何を描いたか」である。
     */
    const labels = buttonLabels('set-view');
    expect(labels.length, '導線を 1 つも拾えていない').toBeGreaterThanOrEqual(2);
    for (const label of labels) {
      expect(MANUAL, `マニュアルの表に「${label}」が無い`).toContain(`**${label}**`);
    }
  });

  /**
   * 🔴 **版は 1 か所にだけ在る**(P11 で設定 → ヘルプへ移した)。
   * ⚠ 「ヘルプに在る」だけを見ると、**設定にも残ったまま**の二重表示を見逃す ──
   *   マニュアルは 1 か所しか案内しないので、片方が黙って古くなる。
   *   だから**在ることと、もう片方に無いこと**の両方を見る。
   */
  it('🔴 版の在り処がマニュアルと一致し、組み立ては 1 か所だけ', () => {
    const help = readFileSync('src/adapter/ui/render/help.ts', 'utf-8');
    expect(help, 'ヘルプ画面が版を出していない').toContain('help-version');
    /**
     * 🔴 **file 名指しにしない**(2026-08-08、レビュー指摘)。
     * ⚠ 直す前は `settings.ts` に `APP_VERSION` が無いことしか見ていなかったので、
     *   **他のどの面に版を生やしても素通り**した ── 題名は「2 か所に出ていない」
     *   なのに、守っていたのは「settings.ts に出ていない」だけだった
     *   (CLAUDE.md「それらしい 1 file を見る型の guard」)。
     * 🔑 いまは**面の file を全数走査**して、組み立てを持つ file が `help.ts`
     *   ただ 1 つであることを**等値**で pin する。
     */
    const dir = 'src/adapter/ui/render';
    const owners = readdirSync(dir)
      .filter((f) => f.endsWith('.ts'))
      .filter((f) => readFileSync(join(dir, f), 'utf-8').includes('APP_VERSION'))
      .sort();
    expect(owners, '版を組み立てる file が 1 つではない(綴りが分かれると必ず食い違う)').toEqual([
      'help.ts',
    ]);
    expect(MANUAL, 'マニュアルが版の在り処を案内していない').toMatch(
      /\*\*バージョン\*\*は\s*\*\*ヘルプ\*\*/,
    );
  });

  it('🔴 削除(ゴミ箱へ移す)の知らせの文言がマニュアルと矛盾しない', () => {
    // round-2 review M-8: 実装は「元に戻せません」、マニュアルは「戻せます」で
    // **どちらか一方が嘘**だった(実装のほうが古く、user を怖がらせる側だった)。
    // ⚠ 2026-10-12(#1087 流れ 29): 確認を出さなくなり、移したあとの知らせ(`trash-undo.ts`)が
    //   同じ役目を持つ ── 知らせは「移しました」と言い、「戻せません」とは言わない(押せる「元に戻す」が隣に出る)。
    // ⚠ **知らせを組む file だけ見る**(file 全体だと、空にする(purge-trash)の正しい
    //   「元に戻せません」に満たされる ── CLAUDE.md §1「範囲が広すぎる」)
    const src = codeOnly(readFileSync('src/adapter/ui/render/trash-undo.ts', 'utf-8'));
    expect(src, 'ゴミ箱へ移した知らせの文言が読めない').toContain('をゴミ箱へ移しました');
    expect(src, 'マニュアルは「戻せます」と書いてある').not.toContain('戻せません');
    expect(MANUAL).toContain('消したノートはここに入り、**戻せます**');
  });
});

describe('確認の画面とマニュアルの突合(#299)', () => {
  /** マニュアル「確認の画面」の節だけを切り出す。⚠ 節ごと消えたら落ちる。 */
  function section(): string {
    const main = sectionByTitle(MANUAL, '確認の画面');
    expect(main, 'マニュアルに「確認の画面」の節が無い').not.toBeNull();
    // 🔴 危険色のボタンの字の一覧は別の節に分かれている ── 2 つで 1 組として読む(節を統合したら、ここも 1 つへ直す)
    const colours = sectionByTitle(MANUAL, '色の付いた実行ボタンの字');
    expect(colours, 'マニュアルに「色の付いた実行ボタンの字」の節が無い').not.toBeNull();
    return main! + '\n' + colours!;
  }

  /**
   * 🔴 **「何が起きるかがボタンの字に出る」は、マニュアルの約束である。**
   *
   * 危険色を付けるのに `okLabel` を渡し忘れると、既定の **はい** が出る ──
   * 赤い **はい** は「何が起きるか」を何も言っていない。
   * ⚠ 字面の位置ではなく、**`danger: true` を含む object 全部**を数えて見る
   *   (新しい面を足したときに、その面だけ抜けるのを止めるため)。
   */
  /**
   * 🔴 **等値で pin する。「N 件以上」にしない**(#299 段⑤。着地前レビュー R10)。
   *
   * ⚠ 直す前は `toBeGreaterThanOrEqual(5)` で、実数は 7 件だった ── **2 件落としても
   *   緑**である。マニュアルは「不可逆な操作は実行する側のボタンに色が付き、
   *   何が起きるかが書いてある」と約束しているので、落ちた面は**画面と doc が割れる**。
   * 🔑 **足したら 1 行足す**形にする(直したら消さないと落ちるので、忘れられない)。
   */
  const DANGER_SITES: readonly string[] = [
    // ⚠ 2026-10-12(#1087 流れ 29): 「ゴミ箱へ移す」の 2 面(まとめて / 1 件)は確認を出さなくなった ── 移したあとに「元に戻す」を出す
    //   (Gemini 裁定 = #1163 への依頼 29 の Q3)。戻せる操作なので危険色の確認は要らない。危険色の面 2 つが減り、字の種類は 11 → 10。
    'binder.ts:書き込みを打ち切る', // 他のタブの保存権を強制解放
    'binder.ts:ゴミ箱を空にする', // ゴミ箱を空にする
    'binder.ts:完全に消す', // ゴミ箱の行ごとのボタン(台帳 #1852 G2 / 依頼 301 A)── そのノート 1 件だけを消す。「ゴミ箱を空にする」と同じ不可逆
    'main.ts:書き戻す', // 元ファイルへ書き戻す(#1231 段②: 確認に「ファイルとのちがい」が出る。旧「ファイルを上書きする」)
    'main.ts:ノートを渡して開く', // 素のまま起動(同一オリジン)
    'main.ts:使われていない添付を消す', // 使っていない添付を消す(旧「添付を整理する」。#1163 依頼 210 で入口の字に揃えた)
    'main.ts:新しいバージョンに切り替える', // 編集中の下書きを捨てて新しいバージョンへ(#312 ②)
    'binder.ts:この付箋を消す', // 板の付箋を本文の塊ごと消す(#676)── 板の書換は履歴を伸ばさないので戻せない
    /**
     * 🔴 **入れ物ごと捨てる**(#986 段③、2026-09-17)。
     * ⚠ 直す前は、アプリでいちばん重い操作の受けボタンだけ**普通のボタンの顔**を
     *   していた(`promptInApp` に `danger` が無かった ── 1 件消すより重いのに
     *   警告が弱い、という逆転)。着地前レビュー 2 本が独立に挙げた。
     * 🔴 **2026-09-25(#1046 I)に「初期化する」から改名した**。
     */
    'binder.ts:ノートの保存データを初期化する',
    /**
     * 🔴 **別のタブが捨てたと聞いて読み込み直す**(#986 段③)。
     * ⚠ 打っていた字は `AppState` にしか無いので、本当に戻せない
     *   (`main.ts:新しいバージョンに切り替える` と同じ理由・同じ形)。
     * 🔴 **2026-09-25(#1046 K)に「読み込み直す」から改名した**。
     */
    'main.ts:このタブを読み込み直す',
    /**
     * 🔴 **Office の一式を消す前の確認**(#1363 項目 5)。⚠ 押した瞬間に消えていた。
     * 戻す道はあるが(もう一度ダウンロード)約 100MB なので、危険色にする。
     */
    'binder.ts:消す',
    /**
     * 🔴 **フラグを切り替えて再読み込みする前の確認**(#1087)。編集中だけ出る。
     * ⚠ 打っていた字は保存されないので、`main.ts:新しいバージョンに切り替える` と同じ理由で危険色。
     */
    'main.ts:再読み込みしてフラグを反映する',
    /**
     * 🔴 **ワークスペースをノートごと削除する前の確認**(#1455)。元に戻せない(ゴミ箱を通らない)。
     */
    'binder.ts:削除する',
    /**
     * 🔴 **コマンドシェルの `rm`**(#274)。ゴミ箱へ入れる確認(あとで戻せる)。危ないコマンドは表の `dangerous` が 1 件(rm)だけで、
     * ボタンの字はそれに合わせて「何が起きるか」を書く。
     */
    'binder.ts:ゴミ箱へ入れる',
    /**
     * 🔴 **編集中にワークスペースを切り替える前の確認**(#1455 レビュー ⚠5)。編集中だけ出る。
     * ⚠ 打っていた字は保存されないので、`main.ts:新しいバージョンに切り替える` と同じ理由で危険色。
     */
    'main.ts:切り替える',
  ];

  it('🔴 危険色の確認は、全部「何が起きるか」をボタンに書いている', () => {
    const files = ['src/adapter/ui/actions/binder.ts', 'src/main.ts'];
    const found: string[] = [];
    for (const f of files) {
      const base = f.slice(f.lastIndexOf('/') + 1);
      for (const m of codeOnly(readFileSync(f, 'utf-8')).matchAll(
        /\{[^{}]*danger:\s*true[^{}]*\}/g,
      )) {
        const label = /okLabel:\s*'([^']+)'/.exec(m[0])?.[1];
        // ⚠ 赤い「はい」は「何が起きるか」を何も言っていない
        expect(label, `危険色なのに字が既定のまま: ${base} ${m[0]}`).toBeTruthy();
        found.push(`${base}:${label ?? '(既定)'}`);
      }
    }
    expect(
      [...found].sort(),
      '危険色の面が増減した ── 足したなら DANGER_SITES に 1 行足す(落ちたなら、その面の警告色が消えている)',
    ).toEqual([...DANGER_SITES].sort());
  });

  /**
   * 🔴 **危険色の面は「例」ではなく**全部**マニュアルに出す**(着地前レビュー R11)。
   *
   * ⚠ 直す前のマニュアルは 4 つを挙げていたが、実装は 6 種類だった ──
   *   抜けていたのは **整理する**(添付の物理削除。**本当に戻せない**)と
   *   **打ち切る**(他のタブの保存権の強制解放)。向きが悪いほうが抜けていた。
   * ⚠ 2026-08-22 に **切り替える**(編集中の下書きを捨てて新しい版へ)が加わり
   *   7 種類になった(#312 ②)。2026-09-04 に **消す**(板の付箋を塊ごと)が加わり 8 種類(#676)。
   */
  it('🔴 危険色のボタンの字が、15 種類とも マニュアルに出ている', () => {
    const labels = [...new Set(DANGER_SITES.map((x) => x.slice(x.indexOf(':') + 1)))];
    expect(labels.length, '危険色の字を 1 つも読めていない').toBe(15);
    const s = section();
    for (const label of labels)
      expect(s, `マニュアル「確認の画面」に「${label}」が無い`).toContain(`**${label}**`);
    // ⚠ 散文の数字も pin する(「数字を 2 か所に書いたら突き合わせる」── 上の
    //   タブ上限の検査と同じ理由。ラベルは全部在るのに数字だけ古い、を許さない)
    expect(s, 'マニュアルの「全部で N 種類」の数字が実装と食い違っている').toContain(
      `全部で ${labels.length} 種類`,
    );
  });

  it('🔴 マニュアルが「取り消しが左」と書き、実装もそう並べている', () => {
    // ⚠ 並びそのものは `tests/adapter/app-dialog.test.ts` が **実際の DOM の順**で
    //   見る。ここが見るのは**マニュアルと実装が同じことを言っているか**である
    const dlg = codeOnly(readFileSync('src/adapter/ui/render/app-dialog.ts', 'utf-8'));
    expect(dlg, '取り消しを先に append していない').toContain('row.append(cancel, ok)');
    expect(section()).toContain('取り消す側が左、実行する側が右');
  });

  it('🔴 ブラウザの確認は 1 つも残っていない(マニュアルの言うとおり)', () => {
    expect(section()).toContain('PKC3 自身の画面');
    const main = codeOnly(readFileSync('src/main.ts', 'utf-8'));
    expect(main, 'window.confirm が残っている').not.toMatch(/\bwindow\.confirm\(/);
    expect(codeOnly(BINDER), 'window.confirm が残っている').not.toMatch(
      /\bwindow\.confirm\(/,
    );
  });
});

describe('ショートカットとマニュアルの突合(#256)', () => {
  /**
   * 🔴 **マニュアル「ショートカットキー」 は 3 つ目の面である**(着地前レビュー 5)。
   *
   * 設定とヘルプの一覧は `KEY_COMMANDS` から出るのでズレようがないが、
   * **マニュアルは手書き**で、しかも焼き込まれてヘルプの中に出る。
   * ⚠ PKC2 はまさにここでズレた(一度 audit したのに再びズレた)ので、
   * **既定の割当と名前が、マニュアルに載っていること**を機械で見る。
   */
  it('🔴 既定の割当と名前が、マニュアルに全部載っている', () => {
    // 空振り防止 ── §10 が丸ごと消えたら落ちる
    const section = sectionByTitle(MANUAL, 'ショートカットキー') ?? '';
    expect(section.length, 'マニュアルに「ショートカットキー」の章が無い').toBeGreaterThan(500);
    const missing: string[] = [];
    for (const cmd of KEY_COMMANDS) {
      for (const chord of cmd.defaults) {
        // ⚠ 表示は `chordLabel`(win 表記)── user が読む形そのもので突き合わせる
        const label = chordLabel(chord, false);
        /**
         * 🔴 **太字の鍵 1 つとして探す**(#609。2026-09-04)。
         *
         * ⚠ 直す前は `section.includes(label)` で、**別の鍵の一部**に満たされていた ──
         *   `Alt + \` は `**Ctrl + Alt + \**`(集中)の尻に含まれるので、追記欄の行が
         *   §10 の表に**1 度も無いまま緑**だった(#615 はこの空振りで通っている。
         *   CLAUDE.md §1「救い手が変わっただけ」)。
         * 🔑 表の鍵は全部 `**Alt + [**` の形で書いてあるので、その形で丸ごと当てる。
         */
        if (!section.includes(`**${label}**`)) missing.push(`${cmd.id}: ${label}`);
      }
    }
    expect(missing, 'マニュアルに載っていない既定の割当がある').toEqual([]);
  });

  it('🔴 割り当て直しの導線がマニュアルに書いてある', () => {
    // 🔑 導線は「ショートカットキー」の節と「割り当てを変える」の節の 2 つで 1 組(段が変わっても拾う)
    const section =
      (sectionByTitle(MANUAL, 'ショートカットキー') ?? '') + '\n' + (sectionByTitle(MANUAL, '割り当てを変える') ?? '');
    expect(section.length, 'ショートカットキーの節が無い(空振り)').toBeGreaterThan(500);
    for (const word of ['割り当て', '既定に戻す', 'すべて既定に戻す']) {
      expect(section, `マニュアルに「${word}」の説明が無い`).toContain(word);
    }
  });

  /**
   * 🔴 **逆向き**(#697)── §10 の表に太字で書いた鍵は、全部いまの既定に在る。
   *
   * ⚠ 上の検査は「実装に在る鍵がマニュアルに載っているか」しか見ない。だから
   *   **実装から外した鍵**(`Alt + ↓` / `Alt + ↑`、#524 で 2026-08-28 に外した)が
   *   表に **1 週間残っていても緑**だった ── user は「押しても動かない鍵」を読む。
   * ⚠ 読むのは**表の 1 列目**だけ(散文の `**Ctrl**` / `**Esc**` は鍵の綴りではない)。
   * ⚠ 綴りは `chordLabel(…, false)` の**完全一致**(`Alt + \` が `Ctrl + Alt + \` の
   *   尻に含まれる、という救われ方を作らない)。
   */
  it('🔴 §10 の表に書いた鍵は、全部いまの既定に在る(外した鍵が残らない)', () => {
    const section = sectionByTitle(MANUAL, 'ショートカットキー') ?? '';
    const defaults = new Set<string>();
    for (const cmd of KEY_COMMANDS) {
      for (const chord of cmd.defaults) defaults.add(chordLabel(chord, false));
    }
    const written: string[] = [];
    for (const line of section.split('\n')) {
      if (!line.startsWith('| **')) continue;
      const cell = line.slice(1, line.indexOf('|', 1)).trim();
      for (const m of cell.matchAll(/\*\*([^*]+)\*\*/g)) written.push(m[1]!);
    }
    // 空振り防止 ── 表から鍵を読めていないなら何も守っていない
    expect(written.length, '「ショートカットキー」の表から鍵を 1 つも読めていない').toBeGreaterThan(30);
    const stale = written.filter((k) => !defaults.has(k));
    expect(stale, '既定に無い鍵がマニュアルの表に残っている').toEqual([]);
  });

  /**
   * 🔴 **打鍵中に通る鍵は、門の判定から数える**(#697)。
   *
   * 門は `binder.ts`:コマンドが `whileTyping` を名乗り、**かつ**その和音が文字を
   * 打たない(`typesCharacter` が偽)── の両方。マニュアルは「5 つだけ」と手で
   * 書いていたが、数えると **14** あった(`Ctrl + ;` / `Ctrl + H` / `Ctrl + \` …)。
   * 🔑 一覧も件数も実装から出し、**両向き**で見る(通らない鍵を「効く」と書かない)。
   */
  it('🔴 「打っている最中」に効く鍵の一覧と件数が、門の判定と一致する', () => {
    const section = sectionByTitle(MANUAL, 'ショートカットキー') ?? '';
    const from = section.indexOf('**打っている最中**は');
    const to = section.indexOf('画面を開くキーは');
    const para = from >= 0 && to > from ? section.slice(from, to) : '';
    expect(para.length, '段落が見つからない(空振り)').toBeGreaterThan(100);
    const passing: string[] = [];
    for (const cmd of KEY_COMMANDS) {
      if (cmd.whileTyping !== true) continue;
      for (const chord of cmd.defaults) {
        const c = chordFromString(chord);
        if (c !== null && !typesCharacter(c)) passing.push(chordLabel(chord, false));
      }
    }
    expect(passing.length, '門を通る既定が 1 つも無い(空振り)').toBeGreaterThan(0);
    expect(para, '件数が実装と違う').toContain(`次の ${passing.length} 個です`);
    for (const label of passing) {
      expect(para, `打鍵中に効く「${label}」が段落に無い`).toContain(`**${label}**`);
    }
    // 逆向き ── 段落に太字で書いた鍵(`+` を含む / F キー)は、全部通る側に在る
    const written = [...para.matchAll(/\*\*([^*]+)\*\*/g)]
      .map((m) => m[1]!)
      .filter((s) => s.includes('+') || /^F\d+$/.test(s));
    expect(written.filter((k) => !passing.includes(k)), '通らない鍵を「効く」と書いている').toEqual([]);
  });

  /**
   * 🔴 **割り当てられない組み合わせは `REFUSED` から出す**(#697)。
   * ⚠ 手書きの 6 つは、`Mod+R` / `Mod+P` を足した日に追随していなかった。
   *   断り文も対で見る ── 「コピー・貼り付けなど」だけでは R が断られる理由が読めない。
   */
  it('🔴 割り当てられない組み合わせの一覧と断り文が、REFUSED と一致する', () => {
    // Ctrl + 1 文字の形は 1 つの太字にまとめ、それ以外の形(再読み込みの別の綴り)は 1 つずつ太字で書く
    const isLetter = (r: string): boolean => /^Mod\+[A-Z]$/.test(r);
    const letters = REFUSED.filter(isLetter).map((r) => r.slice('Mod+'.length));
    const others = REFUSED.filter((r) => !isLetter(r)).map((r) => r.replace(/Mod/g, 'Ctrl').split('+').join(' + '));
    expect(letters.length).toBeGreaterThan(6);
    expect(others.length, '再読み込みの別の形(Ctrl+Shift+R / F5 …)が REFUSED に無い').toBeGreaterThanOrEqual(4);
    // 🔑 断る組み合わせは「割り当てられないキー」と「ブラウザが先に取るキー」の 2 節に分かれて書いてある
    //   ── 親の「ショートカットキー」の節ごと読む(小節の分け方が変わっても拾う)
    const section = sectionByTitle(MANUAL, 'ショートカットキー') ?? '';
    expect(section.length, '割り当てられない組み合わせを書いた節が無い').toBeGreaterThan(200);
    expect(section).toContain(`**Ctrl + ${letters.join(' / ')}**`);
    for (const o of others) expect(section, `マニュアルに「${o}」が無い`).toContain(`**${o}**`);
    const refused = validateBinding('create-entry', 'Mod+R', {});
    expect(refused?.kind).toBe('refused');
    for (const word of ['再読込', '印刷']) {
      expect(refused?.message, `断り文が「${word}」に触れていない`).toContain(word);
      expect(section, `マニュアルが「${word}」に触れていない`).toContain(word);
    }
  });
});

/**
 * 🔴 **設定の画面の節・項目は、描いた物から数える**(#697)。
 *
 * マニュアルは「画面は 6 つに分かれています」と手で書いていたが、描くと **9** あった
 * (「ノートを渡して開くことを許したアプリ」「ノート一覧を見せているアプリ」「貼り付け」が
 * 後から足され、誰も数え直さなかった)。⚠ 数字は真っ先に腐る ── 器を組んで数える。
 */
describe('設定の画面の節とマニュアルの突合(#697)', () => {
  const host = document.createElement('div');
  const renderer = new SettingsRenderer(host);
  renderer.render(initialState);
  const h3s = [...host.querySelectorAll('h3')].map((h) => h.textContent ?? '');

  it('⚠ 前提: 節を数えられていて、重複が無い(空振り防止)', () => {
    expect(h3s.length).toBeGreaterThan(5);
    expect(new Set(h3s).size).toBe(h3s.length);
  });

  it('🔴 節の見出しが全部マニュアルに太字で在り、「N つに分かれています」の N と一致する', () => {
    for (const h of h3s) {
      expect(MANUAL, `マニュアルに設定の節「${h}」が無い`).toContain(`**${h}**`);
    }
    expect(MANUAL, '節の数が実装と違う').toContain(`画面は ${h3s.length} つに分かれています`);
  });

  it('🔴 「設定」の小見出し(h4)が、システムの節の説明に画面の順で全部書かれている(#1087)', () => {
    const h4s = [...host.querySelectorAll('[data-pkc-region="settings-config"] h4')].map((h) => h.textContent ?? '');
    expect(h4s.length, '小見出しを読めていない(空振り)').toBeGreaterThan(3);
    const line = MANUAL.split('\n').find((l) => l.startsWith('「設定」の中は'));
    expect(line, 'マニュアルに「設定」の中の説明が無い').toBeDefined();
    expect(line).toContain(`**${h4s.join(' / ')}**の ${h4s.length} 節です`);
  });

  it('🔴 マニュアルが引用する競合の知らせ 2 文が、app-state.ts の文と一字違わない(#1087)', () => {
    const src = readReducerSource();
    // 実装側は文字列の連結で書かれているので、継ぎ目(引用符 + 改行)を除いてから探す
    const joined = src.replace(/['`]\s*\+\s*\n\s*['`]/gu, '');
    const overlap = '別のタブまたはウィンドウの変更と重なりました。こちらの内容で保存し、';
    const revoked =
      '別のタブまたはウィンドウがこのノートの編集を引き継ぎました。⚠ ここで保存するとそちらの編集を上書きします。必要な内容をコピーしてから「';
    expect(joined, 'app-state.ts に重なりの文が無い').toContain(overlap);
    expect(joined, 'app-state.ts に引き継ぎの文が無い').toContain(`${revoked}\${verb}」を押してください`);
    expect(MANUAL, 'マニュアルの重なりの引用が画面の文と違う').toContain(`「${overlap}…」`);
    expect(MANUAL, 'マニュアルの引き継ぎの引用が画面の文と違う').toContain(`${revoked}編集をやめる」を押してください`);
    expect(src).toContain("? '編集をやめる'");
  });

  it('🔴 「表示」の項目(dt)が全部マニュアルに太字で在り、個数も一致する', () => {
    const dts = [...host.querySelectorAll('[data-pkc-region="settings-user"] dt')].map(
      (d) => d.textContent ?? '',
    );
    expect(dts.length, '表示の項目を読めていない(空振り)').toBeGreaterThan(5);
    for (const d of dts) {
      expect(MANUAL, `マニュアルに表示の項目「${d}」が無い`).toContain(`**${d}**`);
    }
    expect(MANUAL, '表示の項目数が実装と違う').toContain(`の ${dts.length} 個です`);
  });
});

/**
 * 🔴 **§9「困ったとき」の引用は、画面の字そのもの**(#697)。
 *
 * ⚠ 「別のタブで開いています」は #688 で「別のタブかウィンドウで…」に変わったのに、
 *   §9 は 2 行とも古い字のままだった ── user は画面の字で表を探すので、
 *   **字が 1 字違えば見つからない**。鉤括弧の中を抜き出して src を grep する。
 * ⚠ `§N「…」` は**マニュアルの節への参照**なので除く(あれは画面の字ではない)。
 */
describe('§9「困ったとき」の引用が画面の字と一致する(#697)', () => {
  const section = sectionByTitle(MANUAL, '困ったとき') ?? '';
  const SRC = srcFiles()
    .map((f) => codeOnly(readFileSync(f, 'utf-8')))
    .join('\n')
    .replace(/`/g, '');

  it('🔴 表の中の「…」は、全部 src のコードに在る', () => {
    expect(section.length, '「困ったとき」が無い(空振り)').toBeGreaterThan(500);
    const quotes: string[] = [];
    for (const row of section.split('\n')) {
      if (!row.startsWith('| ') || row.startsWith('| 症状') || row.startsWith('|---')) continue;
      // ⚠ **節への案内は画面の字ではない**ので落とす。#779 で書き方が
      //    `§4-2「…」` から `→「節の名前」` へ変わったので、両方を落とす
      //    (落とさないと「出す・取り込む」を画面の字として探しに行く)。
      const noRefs = row.replace(/§\d+(?:-\d+)?「[^」]*」/g, '').replace(/→\s*「[^」]*」/g, '');
      for (const m of noRefs.matchAll(/「([^」]+)」/g)) quotes.push(m[1]!.replace(/`/g, ''));
    }
    expect(quotes.length, '引用を 1 つも拾えていない(空振り)').toBeGreaterThan(3);
    const missing = quotes.filter((q) => !SRC.includes(q));
    expect(missing, '画面に無い字を §9 が引いている').toEqual([]);
  });

  /**
   * 🔴 `⚠` で始まる status は **1 種類ではない**。マニュアルは「⚠ だけの警告 =
   * 保存先を確保できていない」と 1 行で括っていたが、`main.ts` を grep すると
   * ⚠ で始まる文は 5 つ ── 種類の数だけ行を持つ(2026-10-06 の用語の総直しで
   * 「エラー:」の行から ⚠ を外した。⚠ は失う・取り消せない文にだけ付ける)。
   */
  it('🔴 ⚠ で始まる status の種類の数だけ、§9 に行がある', () => {
    /**
     * ⚠ **数える先は `main.ts` だけではない**(#811、2026-09-09)。
     * 🔴 保存先の警告は `main.ts` から `features/storage/storage-notice.ts` へ
     *   出した(あそこは**どの test からも実行されない** file なので、判断を置けない)
     *   ── file 名指しのまま数えていたら、**種類が 1 つ減ったのに表は 5 行のまま**
     *   通ってしまう(CLAUDE.md §1「guard を file 名指しで書かない」)。
     * 🔑 だから**字を出しうる file を並べて数える**。⚠ 増えたらここへ足す。
     */
    // (#1589)「この端末に保存できませんでした」は `main.ts` から `portable-persist.ts` の
    //   `persistStatusText` へ出した(判断を test できる所へ)── 数える先に足しただけで、種類は増減していない
    // (#1589 根治)「直前の変更の控えを戻せませんでした」を足した(`main.ts`)→ 5 → 6。§9 に行を足した
    const kinds = [
      'src/main.ts',
      'src/features/storage/storage-notice.ts',
      'src/adapter/platform/storage/portable-persist.ts',
    ]
      .map((f) => codeOnly(readFileSync(f, 'utf-8')))
      .flatMap((t) => [...t.matchAll(/[`'"]⚠ /g)]).length;
    expect(kinds, '⚠ で始まる status の種類が変わった(§9 の表を直す)').toBe(6);
    for (const needle of [
      '保存領域が使えません',
      '⚠ メインのタブへの切り替えに失敗しました',
      '⚠ 添付 N 件を読み込めませんでした',
      '⚠ 直前の変更の控えのうち N 件',
      '⚠ この端末に保存できませんでした',
      '⚠ この HTML ファイルに埋め込まれた中身が',
      'エラー: …',
    ]) {
      expect(section, `§9 に「${needle}」の行が無い`).toContain(needle);
    }
  });
});

describe('移行ガイドと実装の突合', () => {
  it('🔴 受理する PKC2 形式の**件数**が一致する(読めると書いて読めない、を落とす)', () => {
    // 🔴 かつて `MANIFEST_FORMAT` の 8 キーを数えていたが、それは **ZIP だけ**の
    // 母集団で、doc は単一 HTML を含めて数えていた(round-2 review M-6)──
    // `detectPkc2Format` が `'html'` を返さなくしても全緑だった。
    // → **受理しうる形式そのもの**(`Pkc2Format`)を数える
    const src = readFileSync('src/features/import/detect-format.ts', 'utf-8');
    const union = /export type Pkc2Format =([\s\S]*?);/.exec(src)?.[1] ?? '';
    const formats = [...union.matchAll(/\|\s*'([a-z-]+)'/g)]
      .map((m) => m[1]!)
      .filter((f) => f !== 'unknown'); // 「不明」は受理形式ではない
    expect(formats).toContain('html'); // ⚠ ZIP だけの母集団に戻らないよう固定
    expect(MIGRATION).toContain(`全 ${formats.length} 形式`);
    expect(MANUAL).toContain(`全 ${formats.length} 形式`);
  });

  it('🔴 relation の kind が一致する', () => {
    /**
     * ⚠ **正本を読む**(#185 で `features/relation/kinds.ts` へ寄せた)。
     * 初稿は取込 file の literal を正規表現で削り取っていたので、
     * **一覧を 1 か所へ寄せた瞬間に空になって落ちた** ── 実体を動かしたら
     * 指す先も同じ commit で張り替える(壊れたポインタを残さない)。
     * 🔑 import で取れば、そもそも削り取りに失敗しようが無い。
     */
    const kinds = [...RELATION_KINDS];
    expect(kinds.length).toBeGreaterThan(0);
    for (const kind of kinds) {
      expect(MIGRATION, `移行ガイドに kind \`${kind}\` が無い`).toContain(`\`${kind}\``);
    }
    expect(MIGRATION).toContain(`${kinds.length} 種`);
    // ⚠ 取込が**正本を使っている**ことも見る(literal を書き戻したら落とす)
    const src = readFileSync('src/features/import/pkc2-convert.ts', 'utf-8');
    expect(src, '取込が種類の一覧を自前で持っている').toContain('new Set(RELATION_KINDS)');
  });

  it('🔴 一方通行であることが両方に書いてある', () => {
    // user 裁定 2026-07-30。⚠ ここが曖昧だと user は PKC2 を消す
    expect(MIGRATION).toContain('PKC2 に取り込めません');
    expect(MIGRATION).toContain('pkc3-archive');
  });

  /**
   * 🔴 **複数タブと「持ち歩ける 1 枚」の主張が現況と合う**(#696)。
   *
   * ⚠ 「書き込みは 1 タブ(2 枚目は待つ)」は #177 でメインのタブ経由になった後も
   *   1 か月残っていた ── 移行を迷っている人が読む doc なので、古い制限は
   *   **移行しない理由**になる。可逆の 1 枚(`.pkc3.html`)も同じ理由で載せる。
   */
  it('🔴 複数タブは「メインのタブ経由」で、取り込み直せる「PKC3 入り HTML」が載っている', () => {
    expect(MIGRATION).toContain('メインのタブ経由');
    expect(MIGRATION, '古い制限が残っている').not.toContain('2 枚目は待つ');
    expect(MIGRATION).toContain('PKC3 入り HTML');
    // ⚠ 注意書きは**要約せずに引く**(依頼者の指示)── マニュアルの 2 行が両方にそのまま在る
    for (const line of [
      '**1 ファイルごとに別の保存領域**です。2 ファイル書き出して両方に書くと、**中身は混ざりません**が、',
      '**配布された PKC3 入り HTML からは、さらに「PKC3 入り HTML」を書き出せません**',
    ]) {
      expect(MIGRATION, `注意書き「${line}」が移行ガイドに無い`).toContain(line);
      expect(MANUAL, `引用元の「${line}」がマニュアルから消えた`).toContain(line);
    }
  });
});

/**
 * 🔴 **README の主張を、それが写している実体と突き合わせる**(#696)。
 *
 * README は「v3.0.0 を 2026-08-03 に公開済み」「job は verify と smoke の 2 つ」
 * 「probe 6 本(…かんばん)」と、**1 か月前の実態**を書いたままだった ── 版は
 * `package.json`、job は `ci.yml`、probe は `nightly.yml` の step 名が正本なので、
 * そこから出して README に在ることを見る。
 *
 * ⚠ **2026-09-09**: 全量 smoke を `ci.yml` から `smoke.yml`(任意起動)へ出した
 * (user 指示「**自動実行は禁止したはず / 約束では全て任意起動のはず**」)。
 * 🔴 **出した先も README に在ることを見る** ── 出しただけだと、README を読んだ人には
 * 「実ブラウザの検査が消えた」ようにしか見えない(CLAUDE.md「外したら、外したぶんの
 * 門を置き直す」の doc 版)。
 */
describe('README と実体の突合(#696)', () => {
  const README = readFileSync('README.md', 'utf-8');
  const CI = readFileSync('.github/workflows/ci.yml', 'utf-8');
  const NIGHTLY = readFileSync('.github/workflows/nightly.yml', 'utf-8');

  it('🔴 README の「現況」の版が package.json と同じ', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf-8')) as { version: string };
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(README, 'README の版が package.json から離れた').toContain(`v${pkg.version} を`);
  });

  it('🔴 README の CI の表に、ci.yml の job が全部載っている', () => {
    // jobs: の直下(2 字下げ)の key が job 名
    const jobsAt = CI.indexOf('\njobs:\n');
    expect(jobsAt, 'ci.yml に jobs: が無い(空振り)').toBeGreaterThan(0);
    const jobs = [...CI.slice(jobsAt).matchAll(/^ {2}([a-z][a-z0-9-]*):$/gm)].map((m) => m[1]!);
    // ⚠ 2026-09-09: `smoke` を出したので PR gate は検査 job 3 つ(`audit` / `static` / `unit`)+ 集約の `verify`。
    //   この下限は**空振り防止**であって「2 つ以上あるべき」という主張ではない
    //   ── 切り出しが壊れて 0 件になった形で「全部載っている」と言わないためのもの。
    expect(jobs.length, 'job を読めていない(空振り)').toBeGreaterThanOrEqual(2);
    for (const j of jobs) {
      expect(README, `README の CI の表に job「${j}」が無い`).toContain(`\`${j}\``);
    }
  });

  it('🔴 README に、任意起動へ出した全量 smoke の行が在る', () => {
    // 🔑 実体(workflow の `name:`)を正本にして、README がそれを写しているかを見る
    const SMOKE = readFileSync('.github/workflows/smoke.yml', 'utf-8');
    const name = /^name: (.+)$/m.exec(SMOKE)?.[1]?.trim() ?? '';
    expect(name, 'smoke.yml の name: が読めていない(空振り)').not.toBe('');
    expect(README, `README に「${name}」の行が無い(押す口が doc から消えた)`).toContain(name);
    expect(README, 'README が smoke.yml の在り処を書いていない').toContain('smoke.yml');
  });

  it('🔴 README の nightly の行に、nightly.yml の Probe の step 名が全部載っている', () => {
    const probes = [...NIGHTLY.matchAll(/^\s+- name: (Probe — [^(\n]+?)\s*(?:\(|$)/gm)].map((m) => m[1]!.trim());
    expect(probes.length, 'Probe の step を読めていない(空振り)').toBeGreaterThanOrEqual(5);
    for (const p of probes) {
      expect(README, `README に「${p}」が無い`).toContain(`\`${p}\``);
    }
    expect(README, 'README が probe の本数を数えていない').toContain(`probe ${probes.length} 本`);
  });

  /**
   * 🔴 **「図の全数」の在り処が変わった**(2026-09-11、user 指示
   * 「フルスモークCIを自動起動しないように設定しろ」)。
   *
   * ⚠ かつては `nightly.yml` の注記に在り、この test も夜を見ていた ── いまは
   *   **全量 smoke ごと `smoke.yml`(押したときだけ)へ移った**。
   * 🔑 ここで見るのは「**doc が在り処を言い当てているか**」である ── 22 種の焼きは
   *   重いので、**どこを押せば回るのか**が読めないと誰も回さない。
   * ⚠ 空振り防止に**夜に戻っていないこと**も併せて見る(両方に書くと、
   *   次に読む人が「夜が回している」と誤解する)。
   */
  it('🔴 図の全数は「押したときだけ」の側に在り、README もそう書いている', () => {
    const SMOKE = readFileSync('.github/workflows/smoke.yml', 'utf-8');
    const spec = readFileSync('tests/smoke/mermaid-all.smoke.spec.ts', 'utf-8');
    // ⚠ 空振り防止 ── 当の spec が実在する(消えていたら「全量に入っている」が嘘になる)
    expect(spec, '図の全数の spec が読めていない').toContain('mermaid');
    expect(SMOKE, '押す口が全量を回していない(図の全数もここに入る)').toContain('test:smoke');
    expect(NIGHTLY, '図の全数が夜へ戻っている').not.toContain('図の全数');
    expect(README, 'README が図の全数の在り処を書いていない').toContain('図の全数');
  });
});

/**
 * P8 段⑱: 🔴 **導線の置き場所が腐らないようにする**(レビュー H)。
 *
 * 🔴 実際に腐っていた:段⑤ で「上の帯」から左の列へ移したのに、マニュアルは
 * 「上の帯のボタン」「上の帯の **取り込む**」「**整理** メニュー」「**新規** メニュー →
 * **+添付**」と書いたままだった ── どれも**画面に存在しない**。
 * 「メニュー」は `<details>` を外した段①で消えた語なので、機械的に止められる。
 */
describe('導線の置き場所(P8 段⑱)', () => {
  it('🔴 マニュアルが、存在しない「メニュー」を名乗らない', () => {
    /**
     * 🔴 **禁止の目的は「画面に無い物を案内しない」であって、語の抹殺ではない**
     *   (2026-08-27、#426 段① で前提が変わった)。
     *
     * ⚠ 直す前はこの検査が **「メニュー」という語そのもの**を禁じていた ──
     *   `<details>` を外した段① の時点では、画面にメニューが**1 つも無かった**ので
     *   それで正しかった。
     * 🔴 **いまは在る**:右クリックのメニュー(#426 段①)と、ブラウザ既定のメニュー。
     *   ⚠ 語ごと禁じたままにすると、**実在する動線を書けなくなる**
     *   ── それは「記法を減らすと動線が減る」と同じ向きである。
     *
     * 🔑 だから**在る物を等値で pin する**(`KNOWN_DEAD` と同じ作法)──
     *   ⚠ 新しく「メニュー」と書いたら**必ず落ちる**ので、
     *   書いた人は「それは本当に画面に在るか」を 1 度必ず問うことになる。
     */
    const ALLOWED_SUBSTRINGS: readonly string[] = [
      // #426 段①:行を右クリックすると出る(実在する)
      '右クリック',
      // ⚠ ブラウザ既定のメニュー ── 奪っていないことを案内する行
      'ブラウザのメニュー',
      // Office のウィンドウの中の LibreOffice のメニューバー(実在する。`public/office/host.html` が
      // 「LO のメニューバー」を覆わない位置に帯を出す作りにしている)。キーボードの無い端末の保存の道
      'Office のウィンドウのメニュー',
    ];
    const lines = MANUAL.split('\n')
      .filter((l) => l.includes('メニュー'))
      .filter((l) => !ALLOWED_SUBSTRINGS.some((ok) => l.includes(ok)));
    expect(lines, `存在しない「メニュー」を案内している:\n${lines.join('\n')}`).toEqual([]);
    // ⚠ 空振り防止 ── 許した語が**実際にマニュアルに在る**こと
    //   (在らないなら、この許しは死んでいる = 次に語ごと禁じ直すべき)
    for (const ok of ALLOWED_SUBSTRINGS) {
      expect(MANUAL, `許した「${ok}」がマニュアルに無い(許しが死んでいる)`).toContain(ok);
    }
  });

  it('🔴 マニュアルが「上の帯」に書き出し・取込を置いていない', () => {
    for (const word of ['上の帯の **取り込む**', '上の帯のボタン', '上部の **整理**']) {
      expect(MANUAL, `${word} は画面に存在しない`).not.toContain(word);
    }
  });

  it('🔴 全体の操作は**左の列**にある(実装と突き合わせる)', () => {
    // ⚠ **置き場は 2 つに分かれた**(#239)── 左の列に残したものと、設定へ
    //   逃がしたもの。どちらも `commands.ts` の 1 か所が持つので、そこと突き合わせる
    //   (shell.ts を grep する形のままだと、移した 3 つが**どこにも縛られない**)
    for (const label of [...COLLECTION_COMMANDS, ...SETTINGS_COMMANDS].map((c) => c.label)) {
      expect(COMMANDS, `${label} が実装から消えた`).toContain(`'${label}'`);
      expect(MANUAL, `${label} がマニュアルに無い`).toContain(label);
    }
    // 左の列が持つのは「よく押すもの」だけ ── 器は shell.ts、並べる一覧は collection-bar.ts に在る
    // (#582 で一覧を shell から出した。畳んだ縁も同じ一覧を読むため)
    expect(SHELL, '左の列が操作の帯の一覧を読まなくなった').toContain('collectionBarItems');
    expect(
      readFileSync('src/adapter/ui/render/collection-bar.ts', 'utf-8'),
      '帯の一覧が COLLECTION_COMMANDS を読まなくなった',
    ).toContain('COLLECTION_COMMANDS');
  });

  it('🔴 添付の参照を本文へ入れる導線が**実在する**(書ける形式なのに書けない、を作らない)', () => {
    // マニュアル「Markdown と拡張記法」 が「参照をコピー」を案内している以上、実装に無ければ嘘になる
    expect(MANUAL).toContain('参照をコピー');
    // ⚠ **文字列が在るか**では当てられない ── `data-pkc-field` にも同じ語が
    //    出るので、action を消しても満たされる(変異試験で実際に生き残った)。
    //    受け口(binder)と押した結果(smoke)の両端で見る
    expect(BINDER, 'copy-asset-ref を受ける口が無い').toContain("'copy-asset-ref':");
    // 組み立ては描画側(`asset-ref-format.ts`)── binder は**渡すだけ**にしてある
    expect(DETAIL, '貼れる形を作る経路が無い').toContain('formatAssetRef(');
  });

  it('🔴 1 件書き出しの説明が、実際に落ちる形式と合っている', () => {
    // 🔴 実装は可逆アーカイブ(.pkc3-notes.zip、#1017 段④b で `.pkc3.zip` から改名)
    // ── かつて tooltip は「Markdown で保存します」だった
    expect(ENTRY_ACTION_SRC).toContain('.pkc3-notes.zip');
    expect(ENTRY_ACTION_SRC, 'Markdown と嘘を書いている').not.toContain('Markdown で保存します');
  });
});

/**
 * 🔴 **書いたクラス名に、当たる規則が在る**(2026-08-08、レビュー指摘で追加)。
 *
 * ⚠ フラグ画面の説明文 5 か所が `class="settings-note"` で書かれていたのに、
 * `app.css` の規則は **`[data-pkc-field='settings-note']`** だけだった ──
 * `.settings-note` という規則はリポジトリに 1 本も無く、**フラグ画面の説明が
 * 全部無スタイル**(本文と同じ字の大きさ・同じ色)で出ていた。設定画面と
 * 並べたときに見た目が揃わない。
 *
 * 🔑 **綴りが 2 通りあること自体は悪くない**(属性は 1 要素 1 個なので、
 * `data-pkc-field` を別の用途で使う要素はクラスで書くしかない)。悪いのは
 * **片方に規則が無いこと**である。だから「クラスを書いたら規則が在る」を見る。
 * ⚠ `data-pkc-*` セレクタの規約(機能的な選択は属性で)には触れない ──
 *   ここが見るのは**見た目のクラス**だけである。
 */
describe('クラス名と CSS 規則の突合', () => {
  it('🔴 render 層が書いたクラス名に、当たる規則が在る', () => {
    const dir = 'src/adapter/ui/render';
    const used = new Set<string>();
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const text = readFileSync(join(dir, f), 'utf-8');
      for (const m of text.matchAll(/className = '([a-z0-9 -]+)'/g)) {
        for (const cls of (m[1] ?? '').split(' ').filter(Boolean)) used.add(cls);
      }
    }
    // ⚠ 空振り防止 ── 1 つも拾えていないなら、この検査は何も見ていない
    expect(used.size, 'クラス名を 1 つも拾えていない(空振り)').toBeGreaterThan(0);
    const css = readFileSync('src/styles/app.css', 'utf-8');
    const missing = [...used].filter((c) => !new RegExp(`\\.${c}[\\s,{:]`).test(css)).sort();
    expect(missing, '当たる規則が無いクラスを書いている(無スタイルで出る)').toEqual([]);
  });
});

/**
 * 🔴 **マニュアルの節を指す参照が、指す先とずれていない**(#261 で実際にずれた)。
 *
 * ## ⚠ 番号ではなく**名前**で指す(#779、2026-09-07 に切り替えた)
 *
 * 直す前は `マニュアル §7-3` のように**節番号**で指していた。⚠ 番号は
 * 節を 1 つ挿すと**以降が全部動く** ── #251 で §7-2 に「文字を貼る」を入れたとき、
 * マニュアル内部の 4 か所は直したのに、**外から指していた 4 か所**が別の節を指したまま
 * 残った。🔑 #779 で節番号そのものを全廃したので、参照は
 * **「マニュアル」の直後に節の名前を鉤括弧で書く**形に統一した(外の 47 か所を書き換えた)。
 *
 * 🔑 **門は「その名前を含む見出しがちょうど 1 つ在る」**である ──
 * ⚠ 「在るか」だけでは空振りする(同じ語を含む見出しが 2 つあると、どちらを
 * 指しているか分からないまま緑になる)。⚠ 節を改名すると 0 個になって落ちる ──
 * それがこの検査の目的である。
 */
/**
 * 🔴 **#779 段② の成果を、機械で守る**(2026-09-08)。
 *
 * user レポート(#779)を受けて、見出しから**章と節の番号**(`4-2` など 19 個)と
 * **日付**(8 件)を全廃した(PR #788)。⚠ ところが**それを守る検査が 1 つも無かった** ──
 * 次に節を足す人が `### 集計(2026-09-10)` と書けば、**誰にも止められずに戻る**。
 *
 * 🔑 だから「戻ってこないこと」を門にする。⚠ **空振り防止**として、見出しそのものが
 *   数えられていることを先に見る(見出しを 1 つも拾えていなければ、下は常に真である)。
 * ⚠ 囲みの中の `#` は見出しではない ── そこには日付も番号も自由に書ける。
 */
/**
 * 🔴 **見出しの拾い方そのものを、自前の原稿で検める**(2026-09-08、#793)。
 *
 * ⚠ いまのマニュアルの囲みの中には `#` の行が **6 件**在るが、H5 でも同名でも
 *   「そのほか」でもないので、**本文に当てるだけでは囲みの除外が効いているか
 *   分からない**(変異試験が SURVIVED で教えた ── 除外を外しても全部緑だった)。
 * 🔑 だから**対照群を自分で作る**(CLAUDE.md「期待値は『別の綴り』ではなく
 *   『別の観測』から作る」)。
 */
describe('マニュアルの見出しの拾い方(scanHeadings)', () => {
  it('🔴 囲みの中の `#` は見出しにしない ── 対照群つき', () => {
    // 対照群 ── 囲みの外なら拾う
    expect(scanHeadings('##### 小見出し').map((h) => h.level)).toEqual([5]);
    // ① 囲みの中は拾わない
    expect(scanHeadings(['```', '##### 小見出し', '```'].join('\n'))).toEqual([]);
    expect(scanHeadings(['~~~md', '# 例', '~~~'].join('\n'))).toEqual([]);
    // ② 囲みが閉じたら、また拾う
    expect(
      scanHeadings(['```', '# 中', '```', '## 外'].join('\n')).map((h) => h.title),
    ).toEqual(['外']);
    // ③ 段と行を持っている(呼ぶ側が段で絞れる)
    expect(scanHeadings(['## 章', '', '#### 小節'].join('\n'))).toEqual([
      { level: 2, title: '章', line: 1 },
      { level: 4, title: '小節', line: 3 },
    ]);
    // ④ `#` の後ろに空白が無いものは見出しではない(`#tag` を拾わない)
    expect(scanHeadings('#タグ')).toEqual([]);
  });

  it('空振り防止 ── 本文からもちゃんと拾えている', () => {
    // 下限 60 は tripwire(章立て刷新後の規模でも通る値。数を目標にしない)
    expect(MANUAL_HEADINGS.length, 'マニュアルの見出しを 1 つも拾えていない').toBeGreaterThan(60);
    // 🔑 「囲みの中の `#` は見出しではない」は上の①②の自前の原稿で見る
    //   (実物のマニュアルに囲みの中の `#` 行が在ることには頼らない ── 書き直しで無くなっても落とさない)
  });
});

describe('マニュアルの見出しは、番号も日付も持たない(#779 段②)', () => {
  /** 見出し(H2〜H5)。⚠ 走査は `scanHeadings` 1 か所(この file の頭)。 */
  const heads = MANUAL_HEADINGS.filter((h) => h.level >= 2 && h.level <= 5).map((h) => h.title);

  it('空振り防止 ── 見出しをちゃんと拾えている', () => {
    // 🔑 下の 2 件は「0 件であること」を見るので、**拾えていないと必ず緑**になる
    // 下限 60 は tripwire(章立て刷新後の規模でも通る値。数を目標にしない)
    expect(heads.length, 'マニュアルの見出しを 1 つも拾えていない').toBeGreaterThan(60);
  });

  it('🔴 見出しに日付が入っていない(「いつ入ったか」は本文か CHANGELOG へ)', () => {
    const bad = heads.filter((h) => /20\d{2}-\d{2}(-\d{2})?/.test(h));
    // ⚠ 目的を文言に入れる ── 落ちた人が「なぜ駄目か」をここで読めるようにする
    expect(bad, '見出しに日付が戻っている ── 日付は本文の 1 行か CHANGELOG に置く').toEqual([]);
  });

  it('🔴 見出しが番号で始まっていない(節を 1 つ挿すと以降が全部ずれるため)', () => {
    /*
     * 🔑 拾うのは**節番号の形だけ** ── `4. 画面のならび` と `4-2 設定` / `4-8b …`。
     * ⚠ 1 稿目は「数で始まる」で拾って**4 件の正しい見出しに当たった**
     *   (`1 面で編集する` / `2 ペインで整理する` / `1 件だけ渡す` / `2 ペインの面で`)──
     *   数そのものは名前の一部でありうる(CLAUDE.md §1「範囲が広すぎて満たされる」)。
     */
    const bad = heads.filter((h) => /^\s*\d+(\.\s|-\d+[a-z]?\s)/.test(h));
    expect(bad, '見出しが番号で始まっている ── 参照は →「名前」で書く').toEqual([]);
  });
});

/**
 * 🔴 **執筆規約 条 9 を機械で守る**(2026-09-08、user 裁定)。
 *
 * 規約(`docs/development/manual-style-2026-09.md`)の条 9 は
 * 「**記号は 🔴 ⚠ 🔑 の 3 種のみ**」である。⚠ 置くまでは**散文の規律**でしかなく、
 * 次に節を書く人が 💡 や 📌 を持ち込んでも**誰も止められない**
 * (同じ doc が「置けていない条は『まだ守っていない』と書く」と決めている)。
 *
 * 🔑 **数えるのは「行の頭に立つ記号」だけ**である ── 注記はそこにしか立たない。
 * ⚠ **表の升は数えない**(`| 🟢 できる | …`)── 升の印は**注記ではなくデータ**で、
 *   product の画面に出る字(▾ / ⌘ / ⧉)と同じ扱いである。🔑 升を外す行は**書いていない**
 *   ── 表の行は 1 字目が `|` なので、「行の頭の 1 字だけ見る」時点で対象外になる
 *   (1 稿目は `if (/^\s*\|/.test(raw)) continue;` と書いていたが、変異試験が
 *   **SURVIVED** で「それが無くても同じ」と教えた ── CLAUDE.md「『これが無いと壊れる』と
 *   書く前に、外して壊れるのを見る」)。
 * 🔑 **除外が効いていることは、自前の小さな原稿で見る** ── いまの本文には囲みの中の
 *   記号も升の頭の記号も**在らない**ので、本文に当てるだけでは除外を外しても緑になる
 *   (これも変異試験が SURVIVED で教えた)。だから拾い方を関数にして、対照群を当てている。
 * ⚠ **範囲は「字の種類」で決める**(CLAUDE.md「見えないものを止める検査は、範囲を
 *   字の種類で決める」)── 絵の記号(U+2600〜27BF / U+26A0 / U+1F300 以降)だけを見る。
 *   矢印(→ ←)・図形(▾ ▶ ★)・罫線(─)は**文章の部品**なので対象外である。
 */
describe('マニュアルの記号は 🔴 ⚠ 🔑 の 3 種だけ(執筆規約 条 9)', () => {
  const ALLOWED = ['\u{1F534}', '\u26A0', '\u{1F511}'];

  /**
   * 行の頭に立つ「絵の記号」を集める。⚠ 囲みの中は数えない。
   * 🔑 **関数にしてある**(MANUAL に固定しない)── 下で**自前の小さな原稿**に当てて、
   *   囲みの除外と表の升の扱いが**実際に効いていること**を見るためである
   *   (CLAUDE.md「『これが無いと壊れる』と書く前に、外して壊れるのを見る」)。
   */
  const leadingMarks = (text: string): { ok: string[]; bad: { line: number; text: string }[] } => {
    const ok: string[] = [];
    const bad: { line: number; text: string }[] = [];
    let fence = false;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i]!;
      if (/^\s*(```|~~~)/.test(raw)) {
        fence = !fence;
        continue;
      }
      if (fence) continue;
      // 引用符・箇条書きの印・見出しの `#` を落として、本文の 1 字目を取る
      const body = raw.replace(/^[>\s]*/, '').replace(/^(?:[-*+]\s+|\d+\.\s+|#{1,6}\s+)/, '');
      const head = [...body][0];
      if (head === undefined) continue;
      const c = head.codePointAt(0)!;
      const pictorial = c === 0x26a0 || (c >= 0x2600 && c <= 0x27bf) || c >= 0x1f300;
      if (!pictorial) continue;
      if (ALLOWED.includes(head)) ok.push(head);
      else bad.push({ line: i + 1, text: raw.slice(0, 60) });
    }
    return { ok, bad };
  };

  const found = leadingMarks(MANUAL);

  it('空振り防止 ── 行の頭に立つ記号をちゃんと拾えている', () => {
    // 🔑 下の 1 件は「0 件であること」を見るので、**拾えていないと必ず緑**になる
    // ⚠ 2026-10-06 の言葉の総直しで、本文の 🔴 / 🔑 を外し、⚠ は「失う・取り消せない」文だけに
    //   絞った(500 件超 → 十数件)。許可の一覧(ALLOWED)は上限なので 3 種のまま ──
    //   拾い方の健全性は、残した ⚠ が拾えていることで見る
    expect(found.ok.length, 'マニュアルの記号を 1 つも拾えていない').toBeGreaterThan(7);
    expect(found.ok, '⚠ が 1 件も無い ── 拾い方が狭すぎる').toContain('⚠');
  });

  /**
   * 🔑 **拾い方そのものを、自前の原稿で検める。**
   * ⚠ いまのマニュアルには「囲みの中の記号」も「升の頭の記号」も**在らない**ので、
   *   本文に当てるだけでは**除外が効いているか分からない**(変異試験が SURVIVED で
   *   教えた ── 除外を外しても本文は同じ結果になる)。だから**対照群を自分で作る**。
   */
  it('🔴 拾うのは「本文の行の頭」だけ ── 囲みの中と表の升は数えない', () => {
    const BULB = '\u{1F4A1}';
    // 対照群 ── 同じ字が、本文の行の頭に立てば拾われる
    expect(leadingMarks(`${BULB} 本文の行`).bad, '本文の行頭の記号を拾えていない').toHaveLength(1);
    // ① 囲みの中は数えない
    expect(leadingMarks(['```', `${BULB} 囲みの中`, '```'].join('\n')).bad).toEqual([]);
    // ② 表の升は数えない(1 字目が `|` なので、頭の 1 字を見る時点で外れる)
    expect(leadingMarks(`| ${BULB} できる | 説明 |`).bad).toEqual([]);
    // ③ 引用・箇条書き・見出しの印は落としてから見る(注記はその後ろに立つ)
    expect(leadingMarks(`> - ${BULB} 引用の中の箇条書き`).bad, '印を落とせていない').toHaveLength(
      1,
    );
    // ④ 許した 3 種は拾わない
    for (const ch of ALLOWED) expect(leadingMarks(`${ch} 本文の行`).bad).toEqual([]);
  });

  it('🔴 4 種目の記号が持ち込まれていない(規約 条 9)', () => {
    expect(
      found.bad,
      '行の頭に規約外の記号が立っている ── ⚠(失う・取り消せない)へ寄せる。🔴 / 🔑 は本文に使わない',
    ).toEqual([]);
  });
});

/**
 * 🔴 **執筆規約 条 5 / 6 を「0 件」で守る**(#793。2026-11 改定で条 4「そのほか」と
 *   「H1〜H4 が全部在ること」の要求は廃止した)。
 *
 * - 条 5: 見出しは H4 まで(H5 を使わない)。**段が揃っていること(H1〜H4 の全部)は求めない**
 *   ── 章立てを組み替えて H4 が 1 つも無くなっても、規約には違反しない。
 * - 条 6: 同じ名前の見出しを 2 つ作らない。
 *
 * ⚠ **空振り防止**: 見出しを一定数拾えていること(下限は tripwire であって規模の目標ではない)。
 */
describe('執筆規約 条 5 / 6(#793)', () => {
  /** 見出し(段, 題名)。⚠ 走査は `scanHeadings` 1 か所(`tests/helpers/manual-style.ts`)。 */
  const heads = MANUAL_HEADINGS;

  it('空振り防止 ── 見出しを段つきで拾えている', () => {
    // 🔑 下の 2 件は「0 件であること」を見るので、**拾えていないと必ず緑**になる
    //   下限 60 は tripwire(章立て刷新後の規模でも通る値。数を目標にしない)
    expect(heads.length, 'マニュアルの見出しを 1 つも拾えていない').toBeGreaterThan(60);
    expect(
      heads.some((h) => h.level === 2) && heads.some((h) => h.level === 3),
      '段を読めていない(章 / 節が無い)',
    ).toBe(true);
  });

  it('🔴 条 5 ── 見出しは H4 まで(H5 を使わない)', () => {
    const bad = heads.filter((h) => h.level >= 5).map((h) => `H${h.level} ${h.title}`);
    expect(
      bad,
      '見出しが 5 段目以上 ── まず節を分けるか、箇条書きに吸収できないか考える(規約 条 5)',
    ).toEqual([]);
  });

  it('🔴 条 6 ── 同じ名前の見出しを 2 つ作らない', () => {
    const seen = new Map<string, number>();
    for (const h of heads) seen.set(h.title, (seen.get(h.title) ?? 0) + 1);
    const bad = [...seen].filter(([, n]) => n > 1).map(([t, n]) => `${t} x${n}`);
    expect(
      bad,
      '同名の見出しが在る ── 検索で引いたときどちらか区別できない(規約 条 6)',
    ).toEqual([]);
  });
});

/**
 * 🔴 **執筆規約 条 8 ── ガイドの表にキーの一覧を作らない**(#779 段⑤、2026-09-08)。
 *
 * ⚠ 直す前は**同じ 4 つのキーが 2 か所**に書かれていた:
 *   ① 書式パネル(ガイド)の「ボタンが無い書式」の表 ── 3 列目が「既定のキー」
 *   ② ショートカットキー(早見表)の「編集しているとき」の表
 *   🔴 **綴りが違う**(`` `Alt` + `Shift` + `H` `` と `**Alt + Shift + H**`)ので、
 *   素朴な `grep` では **1 か所しか出ない** ── 片方だけ直す日が来る。
 *
 * 🔑 規約 条 8「**ガイドに一覧を書かない。早見表に説明を書かない**」に沿って寄せた:
 *   ガイドは「何になるか」だけ、キーは早見表 1 か所。
 * ⚠ **「マニュアル全体でキーの綴りが 1 回ずつ」にはできない** ── 手順の文の中で
 *   同じキーに触れるのは正しい(実測: `Alt + Shift + W` は 3 か所、`Ctrl + Shift + P`
 *   は 7 か所)。だから見るのは**この節の表の中だけ**である
 *   (CLAUDE.md §1「主張そのものが成り立たない条件を置かない」)。
 */
describe('執筆規約 条 8 ── ガイドの表にキーを並べない(#779 段⑤)', () => {
  /** 見出し 1 つぶんの本文(次の `#` 見出しの手前まで)。 */
  function sectionBody(title: string): string {
    // 🔑 自分の本文だけ(小節は含まない)── 表の隣の別の節に満たされない範囲で見る
    const body = sectionByTitle(MANUAL, title, { ownBodyOnly: true });
    expect(body, `見出し「${title}」がマニュアルに無い(この検査は空振り)`).not.toBeNull();
    return body!;
  }

  const GUIDE = 'ボタンが無い書式';

  it('空振り防止 ── その節と、その表を本当に読めている', () => {
    const body = sectionBody(GUIDE);
    const rows = body.split('\n').filter((l) => l.startsWith('|'));
    // 🔑 読めていなければ、下の「キーが無い」は**必ず**成り立ってしまう
    // ⚠ v4.0 Phase 1 / PR-04: ハイライト・取り消し線が書式バーへ移り、表は 3 行(+ 見出しの 2 行)になった
    expect(rows.length, 'ガイドの表を拾えていない').toBeGreaterThanOrEqual(5);
    expect(body, '書式の名前が読めていない').toContain('ハイライト');
  });

  it('🔴 ガイドの表にキーの列を作らない(早見表 1 か所へ寄せる)', () => {
    const rows = sectionBody(GUIDE)
      .split('\n')
      .filter((l) => l.startsWith('|'));
    const bad = rows.filter((l) => /Alt|Ctrl|⌘/.test(l.replace(/`/g, '')));
    expect(
      bad,
      'ガイドの表にキーが並んでいる ── 早見表(→「ショートカットキー」)へ寄せる(規約 条 8)',
    ).toEqual([]);
  });

  it('🔴 早見表の側には 4 つとも残っている(寄せた先が空でない)', () => {
    const flat = MANUAL.replace(/`/g, '').replace(/\*/g, '');
    for (const k of ['H', 'R', 'E', 'X']) {
      expect(flat, `Alt + Shift + ${k} がマニュアルから消えた`).toContain(`Alt + Shift + ${k}`);
    }
  });
});

/**
 * 🔴 **「設定だけを別の端末へ持っていく」で運ぶ物が、マニュアルと実装で揃っている**
 *   (2026-09-08、#779 段⑥)。
 *
 * ⚠ **既にズレていた** ── `PORTABLE_KEYS` は 16 件だが、マニュアルの「入るもの」は
 *   **12 件しか挙げていなかった**(列の幅 / 段の境界線 / 本文のタグの見せ方 が欠落、
 *   「列の畳み方」を「面の畳み方」と呼んでいた)。
 * 🔴 欠落は**無言で出る** ── user は「運んだのに戻らない」としか分からず、
 *   運ばれなかったのか元から無かったのかを**確かめる術がない**。
 * 🔑 だから**実装の label を正本にして、マニュアルに全部在ることを見る**。
 *   ⚠ 件数も pin する(散文の数字は、項目だけ直して数字が古いまま残りやすい)。
 */
describe('設定ファイルで運ぶ物と、マニュアルの突合(#779 段⑥)', () => {
  /** 「入るもの」の段落だけを切り出す。⚠ 面へスコープする(§1「別の面の文字に満たされる」)。 */
  const section = ((): string => {
    const a = MANUAL.indexOf('**入るもの**(');
    const b = MANUAL.indexOf('**入らないもの**', a);
    return a < 0 || b < 0 ? '' : MANUAL.slice(a, b);
  })();

  it('空振り防止 ── 「入るもの」の段落を切り出せている', () => {
    expect(section.length, '「入るもの」の段落が見つからない').toBeGreaterThan(100);
    expect(PORTABLE_KEYS.length, '運ぶ鍵を 1 つも読めていない').toBeGreaterThan(10);
  });

  it('🔴 運ぶ鍵の名前が、マニュアルに 1 つ残らず載っている', () => {
    const missing = PORTABLE_KEYS.filter((k) => !section.includes(k.label)).map(
      (k) => `${k.key}(${k.label})`,
    );
    expect(
      missing,
      'マニュアルの「入るもの」に載っていない設定がある ── 運ばれないと user は「戻らない」としか分からない',
    ).toEqual([]);
  });

  it('🔴 散文の件数も実装と合っている', () => {
    expect(section, '「入るもの」の件数が実装と食い違っている').toContain(
      `**${PORTABLE_KEYS.length} 件**`,
    );
  });
});

describe('マニュアルの節を指す参照', () => {
  /** マニュアルの見出し(H2〜H5)。⚠ 走査は `scanHeadings` 1 か所(この file の頭)。 */
  const headings = MANUAL_HEADINGS.filter((h) => h.level >= 2 && h.level <= 5).map((h) => h.title);

  /** 参照を書いてよい場所(散文の doc も含めて**全数**見る)。 */
  const collect = (dir: string, ext: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) collect(full, ext, out);
      else if (name.endsWith(ext)) out.push(full);
    }
    return out;
  };
  const FILES = [
    ...collect('src', '.ts'),
    ...collect('tests', '.ts'),
    ...collect('docs', '.md'),
  ].filter((f) => f !== join('docs', 'manual.md'));

  /**
   * 参照を拾う形。⚠ **綴りをそのまま書かない**(この file 自身が走査の対象なので、
   * 書くと自分に当たる)── 2 つに割って組む。
   */
  const REF = new RegExp('\u30de\u30cb\u30e5\u30a2\u30eb' + '\u300c([^\u300d]{2,})\u300d', 'gs');

  /** コメントの行頭記号・改行を落として 1 本の文字列にする(引用句は行を跨ぐ)。 */
  const flatten = (s: string): string =>
    s.replace(/\n\s*(?:\*|\/\/|>)?\s*/g, '').replace(/\s+/g, '');

  it('🔴 指している節が、いまも 1 つだけ実在する', () => {
    const bad: string[] = [];
    let refs = 0;
    for (const file of FILES) {
      const text = readFileSync(file, 'utf-8');
      // ⚠ ここに**拾う形そのもの**を例として書かない ── 自分のコメントに
      //   当たって落ちる(1 稿目で実際に踏んだ)
      // ⚠ 「マニュアル」の直後に鉤括弧が来る形**だけ**を参照と数える ── 間に「の」を
      //    挟む形は節の名前ではなく**画面の字の引用**なので拾わない(1 稿目で 20 件誤検知)
      // 🔑 **綴りを 2 つに割って組む** ── この file 自身も走査の対象なので、
      //    拾う形をそのまま書くと**自分のコメントに当たって落ちる**(CLAUDE.md §1)
      for (const m of text.matchAll(REF)) {
        refs += 1;
        const name = m[1]!;
        // 🔑 **完全一致が在ればそれ**(「設定」は 3 つの見出しに含まれるが、
        //    `### 設定` そのものが在るので迷わない)。無ければ**ちょうど 1 つ**含む見出し。
        const exact = headings.filter((h) => flatten(h) === flatten(name));
        const hits = exact.length > 0 ? exact : headings.filter((h) => flatten(h).includes(flatten(name)));
        if (hits.length === 0) {
          bad.push(`${file}: 「${name}」という節がマニュアルに無い`);
        } else if (hits.length > 1) {
          bad.push(`${file}: 「${name}」に当たる見出しが ${hits.length} 個ある(どれか分からない)`);
        }
      }
    }
    // ⚠ 空振り防止 ── 参照を 1 件も拾えていないなら、この検査は何も守っていない
    expect(refs, 'マニュアルへの参照を 1 件も拾えていない(検査が空振り)').toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });
});

/**
 * 🔴 **画面の説明(tooltip)を実装と突き合わせる**(2026-08-18)。
 *
 * ⚠ `ACTION_TITLES` は**どの test からも参照されていなかった** ── その結果、
 * Word 書き出しの説明が「**この版では画像は入りません**」のまま残り、
 * 実装(画像も図もグラフも入る)ともマニュアルとも食い違って、
 * **user に「押しても無駄」と思わせていた**。
 * 🔑 「空でないか」を数えるだけの検査は**中身が腐っても通る** ── 等値で pin する
 * (`tests/adapter/collection-commands.test.ts` が既にこの型を使っている)。
 */
describe('情報ペインの説明が実装と合っている(2026-08-18)', () => {
  /**
   * ⚠ **コメントを落としてから見る**(1 稿目で踏んだ)。直した理由を書いた
   * 解説コメントに旧文言(「この版では画像は入りません」)が入っているので、
   * file 全体を見ると**直したのに必ず落ちる**。CLAUDE.md §1「見るのは実行する行」。
   */
  const TITLES = codeOnly(readFileSync('src/features/entry-actions.ts', 'utf8'));

  it('🔴 Word の説明が「入らない」と言っていない(実装は入れている)', () => {
    // 空振り防止 ── ①説明そのものが在る ②コメント落としで本体まで消していない
    expect(TITLES, 'Word の説明が消えている').toContain("'export-entry-docx':");
    expect(TITLES.length, 'コメント落としが本体まで消した').toBeGreaterThan(2000);
    expect(TITLES, '画像が入らないという古い断りが残っている').not.toContain(
      'この版では画像は入りません',
    );
    // マニュアルは「入ります」と書いている ── 画面もそちらへ揃える
    expect(readFileSync('docs/manual.md', 'utf8'), 'マニュアルの側が変わっている').toContain(
      '本文に貼った添付の画像も、図(mermaid)もグラフも入ります',
    );
    expect(TITLES, '画面の説明が「入る」と言っていない').toContain('画像も、図はベクタで');
  });

  /**
   * 🔴 **PowerPoint の説明は「切れ方」を先に言う**(#187 段⑤)。
   * ⚠ Word と同じ顔のボタンが隣に並ぶので、**押す前に違いが分からない**と
   *   「なぜ 12 枚もあるのか」と後から驚く(user 指示 2026-08-21
   *   「画面で何が起きるかで書く」)。
   */
  it('🔴 PowerPoint の説明が、スライドの切れ方を言っている', () => {
    expect(TITLES, 'PowerPoint の説明が無い').toContain("'export-entry-pptx':");
    expect(TITLES, '切れ方を言っていない').toContain('スライドが切れます');
    // マニュアルの側にも切れ方の表が在ること(正本はマニュアル)
    const pptx = sectionByTitle(readFileSync('docs/manual.md', 'utf8'), 'PowerPoint(.pptx)');
    expect(pptx, 'マニュアルに PowerPoint(.pptx)の節が無い').not.toBeNull();
    expect(pptx!, 'その節にスライドの切れ方の表が無い').toMatch(/^\|.*スライド/m);
  });
});

/**
 * 🔴 **落ちたお知らせが、どこにも残らない状態を作らない**(2026-08-18)。
 *
 * アプリの登記表は `NOTICE_KEEP_MAX` 件で頭打ちで、**古い方から静かに落ちる**。
 * 落ちた分の受け皿がどこにも無かったので、**42 件のうち 22 件が既に消えていた**
 * (git の履歴からしか読めない状態だった)。⚠ 受け皿を作っただけでは腐るので、
 * **登記表と CHANGELOG の対応をここで縛る**。
 */
/**
 * 🔴 **選べる絵の数も、マニュアルと突き合わせる**(2026-09-12、#770 段② の
 * 着地前レビュー I)。
 *
 * ⚠ 「**49 種**」は 4 か所に手書きされている(マニュアル / お知らせ / CHANGELOG /
 *   実装の注記)。お知らせと CHANGELOG は**その日の記録**なので凍ってよいが、
 *   **マニュアルは「いまどうなっているか」を言う** ── 50 個目を足した日に、
 *   そこだけ静かに嘘になる(CLAUDE.md §7)。
 */
describe('選べる絵の数が、マニュアルと一致する', () => {
  it('🔴 マニュアルの「N 種」が実装と同じ', () => {
    const manual = readFileSync('docs/manual.md', 'utf8');
    const m = /ゲーム・鍵 など \*\*(\d+) 種\*\*/.exec(manual);
    // ⚠ 空振り防止 ── 引けていないなら、下の比較は何も見ていない
    expect(m, 'マニュアルに選べる絵の数の記述が無い(字が変わった?)').not.toBeNull();
    expect(
      Number(m![1]),
      `実装は ${TILE_ICON_CHOICES.length} 種だが、マニュアルの数字が違う`,
    ).toBe(TILE_ICON_CHOICES.length);
  });
});

/**
 * 🔴 **つながりの図が届く手数も、マニュアルと突き合わせる**(2026-09-12)。
 *
 * ⚠ 直す前は **3 か所**に散っていた ── マニュアルの「**2 手先まで**」/
 *   `inspector.ts` の直書き `depth: 2` / `relation-map.ts` の注記「既定 **1 手**」。
 *   🔴 **注記だけ嘘だった**(呼び側は最初から 2 を渡している)── 数だけ書いた注記は、
 *   呼び側が変わっても誰も直さない。
 * 🔑 正本を `RELATION_MAP_DEPTH` 1 つにして、マニュアルをここで縛る。
 */
describe('つながりの図の手数が、マニュアルと一致する', () => {
  it('🔴 マニュアルの「N 手先まで」が実装と同じ', () => {
    /**
     * ⚠ **太字に依存しない**(2026-09-12、着地前レビュー)── マニュアルには
     *   「2 手先まで」が **2 か所**あり、`docs/manual.md:1973` は太字が付いていない。
     *   太字だけを見ると、手数を上げた日に**片方だけ直って片方が残る**。
     * 🔑 だから**全部拾って、全部同じ数であること**を見る。
     */
    const all = [...MANUAL.matchAll(/(\d+) 段階まで/g)].map((x) => Number(x[1]));
    expect(all.length, 'マニュアルに手数の記述が無い(字が変わった?)').toBeGreaterThan(0);
    expect(
      new Set(all),
      `実装は ${RELATION_MAP_DEPTH} 手だが、マニュアルの数字が違う(拾った値: ${all.join(' / ')})`,
    ).toEqual(new Set([RELATION_MAP_DEPTH]));
  });

  it('🔴 正本が上限を超えていない(超えると、マニュアルだけが嘘になる)', () => {
    /**
     * ⚠ 画面に出るのは **`min(RELATION_MAP_DEPTH, MAX_DEPTH)`**
     *   (`neighbourhood.ts` が `Math.min` で切り詰める)。
     * 🔴 上限を超えた値を正本にすると、上の門が「マニュアルを大きい数へ直せ」と
     *   要求するのに**図は増えない** ── この PR が直した「注記だけ嘘」と同じ型を、
     *   門の形で作り直すことになる(2026-09-12、着地前レビュー)。
     */
    expect(RELATION_MAP_DEPTH).toBeLessThanOrEqual(MAX_DEPTH);
  });

  it('🔴 呼び側が数字を直書きしていない(正本は 1 つ)', () => {
    const src = codeOnly(readFileSync('src/adapter/ui/render/inspector.ts', 'utf8'));
    expect(src, 'つながりの図を呼んでいる箇所が無い(空振り)').toContain('renderRelationMap(');
    expect(src, '手数が直書きに戻っている ── RELATION_MAP_DEPTH を使う').not.toMatch(
      /depth:\s*\d/,
    );
  });
});

/**
 * 🔴 **組み込みアプリの枚数と並びを、マニュアルと突き合わせる**(2026-09-12)。
 *
 * ⚠ **鳴る計器が 0 件だった** ── マニュアルは「最初から入っている **7 つ**」と書き、
 *   名前も 6 つしか並べていなかったが、実装は**8 つ**(+ Office で 9 つ)である。
 *   **SQL で調べる**(#681 段②)と**音/動画**(#683 段①)を足した日に、
 *   ここだけ静かに嘘になった(CLAUDE.md §7「同じ値が複数の場所にある」)。
 * 🔑 だから **①枚数 ②名前 ③並び順**の 3 つを縛る ── 枚数だけだと、
 *   1 枚足して 1 枚消したときに素通りする。
 * ⚠ 見るのは**その段落の中だけ**である ── マニュアル全体で名前を探すと、
 *   各タイルの解説の節に満たされて**常に真**になる(CLAUDE.md §1 の 7 度目)。
 */
describe('組み込みアプリの枚数と並びが、マニュアルと一致する', () => {
  /** ⚠ 一覧を書いている段落だけを切り出す(全文で探すと別の節に満たされる)。 */
  const listPara = ((): string => {
    const from = MANUAL.indexOf('ランチャーに出るのは');
    /**
     * 🔴 **次の文まで入れない**(2026-09-12、着地前レビュー)。
     * ⚠ 直す前は「最初から入っている」まで切っていたので、続く文
     *   (「**予定表** / **連絡先** / **音/動画** のタイルは…」)が段落に入り、
     *   **同じ名前が 2 回出ていた** ── `indexOf` は最初の 1 つを返すので、
     *   **一覧から末尾のタイルを消しても 2 文目の位置が拾われて緑**だった
     *   (変異試験で実際に生き延びた)。
     * ⚠ そして**次に足すタイルは必ず末尾に来る**(`tiles.ts` の注記が 3 回そう書いている)
     *   ので、穴はいちばん危ない場所に開いていた。
     */
    const to = MANUAL.indexOf('のタイルだけです', from);
    return from < 0 || to < 0 ? '' : MANUAL.slice(from, to);
  })();

  it('空振り防止 ── 一覧の段落を切り出せている', () => {
    expect(listPara, 'マニュアルの一覧の段落が引けない(字が変わった?)').not.toBe('');
    expect(listPara.length).toBeGreaterThan(80);
  });

  it('🔴 「最初から入っている N つ」が実装と同じ(Office 無しの端末)', () => {
    const tiles = withBuiltinTiles([], { office: false });
    const m = /最初から入っている (\d+) つ/.exec(MANUAL);
    expect(m, 'マニュアルに枚数の記述が無い(空振り)').not.toBeNull();
    expect(Number(m![1]), `実装は ${tiles.length} 枚だが、マニュアルの数字が違う`).toBe(
      tiles.length,
    );
  });

  it('🔴 「Office を入れてある端末では N つ」が実装と同じ', () => {
    const tiles = withBuiltinTiles([], { office: true });
    const m = /取り込んである端末では (\d+) つ/.exec(MANUAL);
    expect(m, 'マニュアルに Office 込みの枚数の記述が無い(空振り)').not.toBeNull();
    expect(Number(m![1]), `実装は ${tiles.length} 枚だが、マニュアルの数字が違う`).toBe(
      tiles.length,
    );
  });

  it('🔴 名前が 1 枚残らず段落に在り、並び順も実装と同じ', () => {
    const tiles = withBuiltinTiles([], { office: true });
    const at = tiles.map((t) => ({ title: t.title, i: listPara.indexOf(`**${t.title}**`) }));
    const missing = at.filter((x) => x.i < 0).map((x) => x.title);
    expect(missing, `マニュアルの一覧に出ていない組み込みアプリ: ${missing.join(' / ')}`).toEqual(
      [],
    );
    // ⚠ 並び順まで見る ── 足した 1 枚を途中へ挟むと、手が憶えた位置が全部ずれる
    const order = at.map((x) => x.i);
    expect(
      [...order].sort((a, b) => a - b),
      `マニュアルの並びが実装と違う(実装: ${tiles.map((t) => t.title).join(' → ')})`,
    ).toEqual(order);
  });
});

/**
 * 🔴 **数字を 2 か所に書いたら、突き合わせる**(2026-08-18、着地前レビューの指摘)。
 * ⚠ マニュアルの「12 枚まで」は**直書き**で、実装の `MAX_TABS` を上げても
 *   誰も気づかない ── いま一致しているうちに縛る。
 */
describe('2 ペインの上限が、マニュアルと一致する', () => {
  it('🔴 タブの上限の数字が実装と同じ', () => {
    const manual = readFileSync('docs/manual.md', 'utf8');
    expect(manual, 'マニュアルに上限の記述が無い(空振り)').toContain('タブは 1 つのペインにつき');
    expect(manual, `実装は ${MAX_TABS} 枚だが、マニュアルの数字が違う`).toContain(
      `**${MAX_TABS} 枚**まで`,
    );
  });
});

/**
 * 🔴 **「アプリの中から何件読めるか」の字は、5 か所に散っていた**(2026-09-08、#751)。
 *
 * ⚠ 帯の案内 2 か所 / 設定 / マニュアル 2 か所 ── 上限を動かした日に
 *   **どれか 1 つが取り残されて嘘になる**(CLAUDE.md §7「同じ値が複数の場所にある」)。
 *   そして嘘の向きは「**まだ読めます**」なので、user は探しに行って**見つからない**。
 *
 * 🔑 製品側は `NOTICE_READABLE_TEXT` の 1 か所から組み立てるようにした。
 *   ⚠ マニュアルは**字を写すしかない**ので、ここで**全数**突き合わせる。
 * ⚠ 「1 件でも在る」ではなく **全数** ── 5 か所のうち 1 つを直し忘れる形が
 *   まさにこの欠陥だったので、`toContain` では守れない(#702 と同じ型)。
 */
describe('お知らせを何件読めるか(#751)', () => {
  const manual = readFileSync('docs/manual.md', 'utf8');
  /** マニュアルの中で「お知らせが N 件読める」と言っている行を全部拾う。 */
  const claims = manual
    .split('\n')
    .filter((line) => line.includes('お知らせ'))
    .flatMap((line) => [...line.matchAll(/新しい\s*(\d+)\s*件/gu)].map((m) => Number(m[1])));

  it('🔴 マニュアルの件数が、実装の上限と全部一致する', () => {
    // 空振り防止 ── 1 行も拾えていなければ、この検査は何も見ていない
    expect(claims.length, 'マニュアルに件数の記述が無い(空振り)').toBeGreaterThanOrEqual(3);
    expect(
      claims.filter((n) => n !== NOTICE_SHOW_MAX),
      `実装は ${NOTICE_SHOW_MAX} 件だが、マニュアルに違う数が書いてある`,
    ).toEqual([]);
  });

  /**
   * 🔴 **製品側は数を書かず、組み立てる。**
   * ⚠ 直書きに戻ると、この test は**マニュアルしか見ていない**ので気づけない。
   */
  it('🔴 画面に出る字は、上限から組み立てている', () => {
    expect(NOTICE_READABLE_TEXT, '字の組み立て方が変わった').toBe(`新しい ${NOTICE_SHOW_MAX} 件`);
    for (const f of [
      'src/adapter/ui/render/announce.ts',
      'src/adapter/ui/render/settings/notices.ts',
    ]) {
      const src = readFileSync(f, 'utf8');
      expect(src, `${f} が NOTICE_READABLE_TEXT を使っていない`).toContain('NOTICE_READABLE_TEXT');
      // ⚠ **実行する行だけ**を見る(コメントに書いた昔の字に満たされない)
      const code = src
        .split('\n')
        .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
        .join('\n');
      expect(
        /新しい\s*\d+\s*件/u.test(code),
        `${f} に件数が直書きで残っている(上限を動かした日に嘘になる)`,
      ).toBe(false);
    }
  });
});

describe('お知らせの受け皿(CHANGELOG)', () => {
  const CHANGELOG = readFileSync('CHANGELOG.md', 'utf8');
  /** ⚠ 見出し(`### <題名>`)だけを拾う ── 本文の行に満たされない形にする。 */
  const headings = [...CHANGELOG.matchAll(/^### (.+)$/gm)].map((m) => m[1]);

  it('🔴 いま配っているお知らせは、全部 CHANGELOG に在る', () => {
    expect(NOTICES.length, '登記表が空(空振り)').toBeGreaterThan(0);
    for (const n of NOTICES) {
      expect(headings, `CHANGELOG に「${n.title}」が無い(落ちたら読めなくなる)`).toContain(
        n.title,
      );
    }
  });

  /**
   * 🔴 **落ちた分は「身元」で pin する**(2026-08-19、リリース前監査で判明)。
   *
   * ⚠ 1 稿目は「見出しが `NOTICE_KEEP_MAX` より多い」という**数**しか見ておらず、
   *   **落ちた 22 件のうち 21 件を消しても緑**だった(受け皿の意味が消える)。
   *   `NOTICE_KEEP_MAX` は需要側の数なので、供給側を数で縛るのは同型の空振りである。
   * 🔑 `tests/adapter/announce.test.ts` の `KNOWN` と同じ作法 ── **等値の既知リスト**は
   *   「直したら消さないと落ちる」ので忘れられない。
   * ⚠ 新しく落ちた 1 件は、ここへ 1 行足すのが手順である
   *   (`.claude/skills/notice-writing/SKILL.md`)。
   */
  const DROPPED: readonly string[] = [
    /**
     * ⚠ **2027-01-02(2436)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-26 の節に原本
     */
    '並べ替え・元に戻す・作る・足す・取り込みの取り消し: 保存に失敗した時、「…しました」が残らなくなりました',
    /**
     * ⚠ **2027-01-01(2442)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-26 の節に原本
     */
    'ゴミ箱へ移す・名前を変える・コピー: 保存に失敗した時、「…しました」と「元に戻す」が残らなくなりました',
    /**
     * ⚠ **2026-12-29(2437)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-26 の節に原本
     */
    '2 ペインで移す: 保存側に断られた移動の「移しました」が画面の下に残らなくなりました',
    /**
     * ⚠ **2026-12-28(2429)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '図の遅延読み込み: 画面から外れた図を、打ち始めに描き始めないようにしました',
    /**
     * ⚠ **2026-12-28(2426)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '本文に連動するグラフ: 「前へ／次へ」の途中で本文を動かしても、読んでいる所の図に戻ります',
    /**
     * ⚠ **2026-12-28(2423)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '詳細メッセージ画面で、断りの次にすることが切れないようにしました',
    /**
     * ⚠ **2026-12-28(2421)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '右のペインの件数で、スマートフォルダを別に数えるようにしました',
    /**
     * ⚠ **2026-12-28(2416)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '「控えていません」を押すと、理由と次にすることが出るようにしました',
    /**
     * ⚠ **2026-12-28(2413)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '追記欄に打った後で前の控えを「消す」と、いま打った字をすぐ控えるようにしました',
    /**
     * ⚠ **2026-12-28(2410)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '追記欄の「控えていません」が、ノートを移っても今のノートの字に合うようにしました',
    /**
     * ⚠ **2026-12-28(2406)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '打った字を控えられない間は、「保存」のボタンの横に「控えていません」と出るようにしました',
    /**
     * ⚠ **2026-12-28(2403)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '「控えていません」の知らせを、未読に数えて残すようにしました',
    /**
     * ⚠ **2026-12-28(2401)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '付箋の字を打っている間に、別のタブやウィンドウで同じ付箋が変わったら、すぐ知らせるようにしました',
    /**
     * ⚠ **2026-12-28(2399)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '「控えていません」の知らせを、1 画面の編集で打っている間と、次の追記でも出すようにしました',
    /**
     * ⚠ **2026-12-28(2397)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '前の書きかけの控えが残るノートで打つと、控えていないことを知らせるようにしました',
    /**
     * ⚠ **2026-12-28(2395)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '付箋の字の欄の下の断りが、章の編集をやめた後も残る形と、相手の字が届くと消える形を直しました',
    /**
     * ⚠ **2026-12-28(2389)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '長い本文で、打っている行の線が別の行へ移る時の引っかかりを無くしました',
    /**
     * ⚠ **2026-12-28(2388)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '付箋の字を確定した後に保存で断られても、打った字が消えないようにしました',
    /**
     * ⚠ **2026-12-28(2383)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '付箋の字の欄の下の断りが、理由が無くなっても残る形を直しました',
    /**
     * ⚠ **2026-12-28(2382)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '同じ名前の見出しが並ぶノートでも、章だけを編集できるようにしました',
    /**
     * ⚠ **2026-12-28(2380)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '編集まわりの断りも、2 回目から出なくなることがないようにしました',
    /**
     * ⚠ **2026-12-28(2378)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '付箋の字の欄に打ちかけの字を、黙って消さないようにしました',
    /**
     * ⚠ **2026-12-28(2376)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '断られた移動で「移しました」が残らず、並びも元へ戻るようにしました',
    /**
     * ⚠ **2026-12-28(2374)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    'ゴミ箱のフォルダのせいで移せないとき、理由と次の一手を出すようにしました',
    /**
     * ⚠ **2026-12-28(2371)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '保存していない書きかけが、黙って片付けられないようにしました',
    /**
     * ⚠ **2026-12-28(2370)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '同じ理由で 2 回目に断られたときも、エラーを出すようにしました',
    /**
     * ⚠ **2026-12-28(2367)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '付箋の字を直す欄で、打った字が消えたり別の付箋に入ったりしないようにしました',
    /**
     * ⚠ **2026-12-28(2365)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '同じ字の見出しがあるノートで、章の編集が行き止まりにならないようにしました',
    /**
     * ⚠ **2026-12-28(2363)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    'コードブロックの書きかけを、取り違えずに戻せるようにしました',
    /**
     * ⚠ **2026-12-28(2361)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-25 の節に原本
     */
    '1 行ずつの編集の控えから戻しても、前書きが消えないようにしました',
    /**
     * ⚠ **2026-12-28(2359)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-23 の節に原本
     */
    'zip の取り込み完了の件数を、作った物の種類どおりにしました',
    /**
     * ⚠ **2026-12-27(2357)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-23 の節に原本
     */
    'PowerPoint と Markdown の書き出しの zip をドロップしても取り込むようにしました',
    /**
     * ⚠ **2026-12-27(2355)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-23 の節に原本
     */
    'Markdown の書き出しで見出しへのリンクを保つようにしました',
    /**
     * ⚠ **2026-12-26(2353)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-22 の節に原本
     */
    'zip の取り込みで見出しへのリンクを保つようにしました',
    /**
     * ⚠ **2026-12-26(2351)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-22 の節に原本
     */
    'zip の取り込みでも Shift_JIS と判断したことを知らせるようにしました',
    /**
     * ⚠ **2026-12-26(2349)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-22 の節に原本
     */
    'Markdown の zip を取り込み直しても作成日・更新日が変わらないようにしました',
    /**
     * ⚠ **2026-12-26(2347)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-22 の節に原本
     */
    'zip の取り込みで空のフォルダも作るようにしました',
    /**
     * ⚠ **2026-12-26(2345)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-22 の節に原本
     */
    'Markdown の書き出しでフォルダの入れ子を保つようにしました',
    /**
     * ⚠ **2026-12-26(2344)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    '選択同期でフォルダを運ばないようにしました',
    /**
     * ⚠ **2026-12-26(2340)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    '左の一覧から抜粋つきで探せるようにしました',
    /**
     * ⚠ **2026-12-26(2339)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    '何も選んでいないときの案内を短くしました',
    /**
     * ⚠ **2026-12-26(2336)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    '取り込み結果のバーを 1 行にたたみます',
    /**
     * ⚠ **2026-12-26(2335)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    'Markdown の zip も取り込めると案内するようにしました',
    /**
     * ⚠ **2026-12-26(2333)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    '押した直後に説明が重ならないようにしました',
    /**
     * ⚠ **2026-12-26(2331)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    'ページ設定を閉じた形で出すようにしました',
    /**
     * ⚠ **2026-12-26(2329)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    '新しいバージョンの配備の後に、起動で止まりにくくしました',
    /**
     * ⚠ **2026-12-26(2326)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    'zip の取り込みの後の画面を見やすくしました',
    /**
     * ⚠ **2026-12-26(2325)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    'フォルダごと固めた Markdown の zip を、フォルダの形のまま取り込めるようにしました',
    /**
     * ⚠ **2026-12-26(2323)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    '書き出した HTML の図が大きくなりすぎないようにしました',
    /**
     * ⚠ **2026-12-26(2319)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-17 の節に原本
     */
    '本文は最初から左寄せで表示します',
    /**
     * ⚠ **2026-12-26(2319)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-14 の節に原本
     */
    '大きな CSV の DuckDB 予告が、再読み込みのあとでも出るようにしました',
    /**
     * ⚠ **2026-12-26(2319)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-14 の節に原本
     */
    'GPU グラフの左端の棒の名前が「…」で切れないようにしました',
    /**
     * ⚠ **2026-12-26(2317)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-07 の節に原本
     */
    '連動グラフの見出しの案内と、大きな CSV の DuckDB 予告を直しました',
    /**
     * ⚠ **2026-12-25(2315)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-07 の節に原本
     */
    'GPU グラフの棒の名前が狭い幅でも全部出るようになり、系列の凡例が付きました',
    /**
     * ⚠ **2026-12-25(2313)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-07 の節に原本
     */
    '追記欄に季節の演出が付きました',
    /**
     * ⚠ **2026-12-25(2309)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-06 の節に原本
     */
    '追記欄が丸いカードになり、「＋」から添付や挿入ができるようになりました',
    /**
     * ⚠ **2026-12-25(2308)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-06 の節に原本
     */
    '一覧・情報ペイン・アプリのバーを 1 段にそろえました',
    /**
     * ⚠ **2026-12-25(2307)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-05 の節に原本
     */
    '編集画面のバーと書式バーを整えました',
    /**
     * ⚠ **2026-12-25(2304)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-05 の節に原本
     */
    '図が描き上がるときに、下の文章が動かなくなりました',
    /**
     * ⚠ **2026-12-25(2303)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-05 の節に原本
     */
    '読む画面の上のバーを 1 段にまとめました',
    /**
     * ⚠ **2026-12-25(2301)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-05 の節に原本
     */
    '「全文を編集」の開き方と、既製の表の書き方の案内を直しました',
    /**
     * ⚠ **2026-12-25(2297)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-04 の節に原本
     */
    'データフローの DuckDB の予定と、見つからない表の理由が先に分かるようになりました',
    /**
     * ⚠ **2026-12-25(2294)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-04 の節に原本
     */
    '権限を許可したウィジェットの「HTML で保存」で、権限を含めるかを選べるようになりました',
    /**
     * ⚠ **2026-12-25(2292)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-04 の節に原本
     */
    'よく使うチェックリストを「タスクセット」としてまとめて展開できるようになりました',
    /**
     * ⚠ **2026-12-25(2289)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-04 の節に原本
     */
    'タスクの日時を閲覧画面からすぐ決められるようになりました',
    /**
     * ⚠ **2026-12-25(2287)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-04 の節に原本
     */
    '引き継いだ未完了の起点と滞留日数が分かるようになりました',
    /**
     * ⚠ **2026-12-25(2267)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-04 の節に原本
     */
    'AI ピア連携を端末間の同期から分けました',
    /**
     * ⚠ **2026-12-25(2284)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-04 の節に原本
     */
    '同期の状態がいつでも見える表示ランプを付けました',
    /**
     * ⚠ **2026-12-25(2281)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-03 の節に原本
     */
    'お知らせを小さく出し、崩れた表と同期の案内を分かりやすくしました',
    /**
     * ⚠ **2026-12-25(2255)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-03 の節に原本
     */
    '図表の別ウィンドウと編集の開き方の不具合を直しました',
    /**
     * ⚠ **2026-12-25(2259)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-03 の節に原本
     */
    '大きな添付を同期で送り直さなくなりました',
    /**
     * ⚠ **2026-12-25(2274)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-03 の節に原本
     */
    '同期に含める添付の大きさを決め、大型添付は直接渡せるようになりました',
    /**
     * ⚠ **2026-12-25(2260)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-02 の節に原本
     */
    '端末間の同期の状態とサイズが見えるようになりました',
    /**
     * ⚠ **2026-12-25(2264)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-02 の節に原本
     */
    'AI ピアの変更を確かめてから取り込めるようになりました',
    /**
     * ⚠ **2026-12-25(2262)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-02 の節に原本
     */
    'WebDAV の保管先で、S3 の契約なしに iPhone とパソコンを同期できるようになりました',
    /**
     * ⚠ **2026-12-25(2259)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-01 の節に原本
     */
    'ブラウザの AI 連携を設定から切り替えられるようになりました',
    /**
     * ⚠ **2026-12-25(2256)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-01 の節に原本
     */
    'iPhone と PC・Mac の同期をはじめやすくしました',
    /**
     * ⚠ **2026-12-25(2255)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-01 の節に原本
     */
    'iPhone のホーム画面から開いたとき、最上部のタブがぼやけないようにしました',
    /**
     * ⚠ **2026-12-25(2253)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-01 の節に原本
     */
    'iPhone のホーム画面から開いたとき、最上部のタブがくっきり出るようになりました',
    /**
     * ⚠ **2026-12-25(2252)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-01 の節に原本
     */
    'データフロー図の移動と、画像の書き出しの終わりが分かりやすくなりました',
    /**
     * ⚠ **2026-12-23(2245)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-12-01 の節に原本
     */
    '編集まわりの不具合を 5 件直しました',
    /**
     * ⚠ **2026-12-23(2244)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-30 の節に原本
     */
    'iPhone で画面の上端と下端が見やすくなりました',
    /**
     * ⚠ **2026-12-23(2243)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-30 の節に原本
     */
    'ノートのデータの流れを図で見られるようになりました',
    /**
     * ⚠ **2026-12-22(2228)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-30 の節に原本
     */
    'ノートを画像でコピー・PNG で保存できるようになりました',
    /**
     * ⚠ **2026-12-22(2227)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-30 の節に原本
     */
    '表からグラフを 1 回の操作で作れるようになりました',
    /**
     * ⚠ **2026-12-22(2226)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-30 の節に原本
     */
    'PDF の書き出しとスマートフォルダの作成を直しました',
    /**
     * ⚠ **2026-12-22(2229)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-29 の節に原本
     */
    '実機の総点検で見つかった引っかかりを直しました',
    /**
     * ⚠ **2026-12-22(2225)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-29 の節に原本
     */
    'フラグの画面が読みやすくなり、書き出したグラフの幅が指定どおりになりました',
    /**
     * ⚠ **2026-12-17(2066)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-29 の節に原本
     */
    'Parquet や JSON の添付と大きいデータもビューで集計できるようになりました',
    /**
     * ⚠ **2026-12-17(2216)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-29 の節に原本
     */
    '書き出すファイルにビューのグラフと結果の表が入るようになりました',
    /**
     * ⚠ **2026-12-17(2216)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-29 の節に原本
     */
    'HTML ツールが同じノートのビューの結果を読めるようになりました',
    /**
     * ⚠ **2026-12-17(2216)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-29 の節に原本
     */
    'グラフが同じノートのビューや表をそのまま描けるようになりました',
    /**
     * ⚠ **2026-12-17(2216)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-28 の節に原本
     */
    'ノートの中の表どうしを SQL の仮想ビューでつなげるようになりました',
    /**
     * ⚠ **2026-12-17(2216)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-28 の節に原本
     */
    'HTML ツールの名前が短くなり、ツールとグラフの大きさを固定できるようになりました',
    /**
     * ⚠ **2026-12-17(2216)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-28 の節に原本
     */
    '添付してもノートの HTML ツールの入力が消えなくなりました',
    /**
     * ⚠ **2026-12-17(2214)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-28 の節に原本
     */
    'グラフを別ウィンドウで大きく表示し、本文の読み進めに連動させられるようになりました',
    /**
     * ⚠ **2026-12-17(2210)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-27 の節に原本
     */
    'グラフが、読んでいる見出し・ページ・ログの日付に合わせて切り替わるようになりました',
    /**
     * ⚠ **2026-12-17(2210)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-27 の節に原本
     */
    '大量データのグラフを GPU で描き、拡大・移動できるようになりました',
    /**
     * ⚠ **2026-12-17(2209)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-27 の節に原本
     */
    '複数のノートと HTML のツールを、展開して開くだけで使える配布パッケージで書き出せるようになりました',
    /**
     * ⚠ **2026-12-17(722)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-27 の節に原本
     */
    '書き出した閲覧用 HTML でも、ウィジェットが配色に合わせて動き、ファイルを保存・読み込みできるようになりました',
    /**
     * ⚠ **2026-12-14(2197)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-27 の節に原本
     */
    'ウィジェットからファイルを保存・読み込みできるようになりました',
    /**
     * ⚠ **2026-12-14(2197)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-27 の節に原本
     */
    '添付の HTML ウィジェットに、外部スクリプトの読み込みと外部への通信を許可できるようになりました',
    /**
     * ⚠ **2026-12-07(2186)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-27 の節に原本
     */
    '添付の HTML をノートの中でウィジェットとして動かせるようになりました',
    /**
     * ⚠ **2026-12-07(2182)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-27 の節に原本
     */
    'ポインタの近くで光る輪郭が、ふわっと点いて余韻を残して消えるようになりました',
    /**
     * ⚠ **2026-12-07(2170)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-27 の節に原本
     */
    'すぐ使える実践サンプルと HTML ツールを追加しました',
    /**
     * ⚠ **2026-12-06(2170)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-27 の節に原本
     */
    '無限キャンバスで付箋を動かしやすくしました',
    /**
     * ⚠ **2026-12-06(2177)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-27 の節に原本
     */
    'リッチ編集・3D・印刷レイアウト・キャンバスを使いやすくしました',
    /**
     * ⚠ **2026-12-05(2177)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-26 の節に原本
     */
    'メッセージ履歴でボタン名が読めるようになりました',
    /**
     * ⚠ **2026-12-05(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-26 の節に原本
     */
    '関係グラフを最大 1,000 件の大規模表示と 3D で見られるようになりました',
    /**
     * ⚠ **2026-12-05(2177)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-26 の節に原本
     */
    '3D モデルの添付と、3D の図(3d のコードブロック)をその場で回して見られるようになりました',
    /**
     * ⚠ **2026-12-05(2174)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-26 の節に原本
     */
    '付箋ボードが無限キャンバスになり、複数選択・整列・手書きができるようになりました',
    /**
     * ⚠ **2026-12-04(2162 §3〜§6)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-26 の節に原本
     */
    'ノートに書いた HTML ツールが配色に合わせて動き、状態をノートに保存できるようになりました',
    /**
     * ⚠ **2026-12-04(2162)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-26 の節に原本
     */
    'リッチ編集が「編集の仕方」から選べるようになりました',
    /**
     * ⚠ **2026-12-04(2153)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-26 の節に原本
     */
    'Word のように文字の色や段落の揃えを書式バーから変えられるようになりました',
    /**
     * ⚠ **2026-12-04(2153 段 2)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-26 の節に原本
     */
    'ノートごとにページ設定を選べ、印刷レイアウト表示ができるようになりました',
    /**
     * ⚠ **2026-12-04(2153)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-26 の節に原本
     */
    '選んだエントリだけを同期できるようになりました',
    /**
     * ⚠ **2026-12-04(2160)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-25 の節に原本
     */
    'ブロックの右上の言語の表示が、ボタンに重ならなくなりました',
    /**
     * ⚠ **2026-12-04(2160)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-25 の節に原本
     */
    'アクセントの色を変えると、輪郭の光もその色で光るようになりました',
    /**
     * ⚠ **2026-12-03(2159)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-24 の節に原本
     */
    'ツールバーが揃い、フォルダ以外のタブで左のペインが広がりました',
    /**
     * ⚠ **2026-12-03(2159)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-24 の節に原本
     */
    '広い別ウィンドウで、予定表・連絡先・時間・録ったものが幅と高さを使うようになりました',
    /**
     * ⚠ **2026-12-03(2152)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-24 の節に原本
     */
    '画面の細かい崩れを直し、マニュアルを探しやすくしました',
    /**
     * ⚠ **2026-12-03(2152)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-24 の節に原本
     */
    'コード・表・図・入力欄も光り、フォーカスの線がそろいました',
    /**
     * ⚠ **2026-12-02(2151)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-24 の節に原本
     */
    '端末間の同期の中身を暗号化できるようになりました',
    /**
     * ⚠ **2026-12-02(2119)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-24 の節に原本
     */
    '画面の言葉をそろえました',
    /**
     * ⚠ **2026-12-02(2146)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-24 の節に原本
     */
    'マニュアルの旧い章へのリンクが新しい見出しへ移ります',
    /**
     * ⚠ **2026-12-01(2119)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-23 の節に原本
     */
    'SQL で調べる画面が、左にスキーマ・右に欄と結果の 3 つに分かれました',
    /**
     * ⚠ **2026-12-01(2146)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-23 の節に原本
     */
    '組み込みのアプリが、別のウィンドウでいっぱいに開きます',
    /**
     * ⚠ **2026-12-01(2141)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-23 の節に原本
     */
    'メッセージを、どの画面からも開けるようになり、画面下のステータスバーをなくしました',
    /**
     * ⚠ **2026-12-01(2141)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-23 の節に原本
     */
    '画面全体が下にずれて、追記欄の下に空白が出る不具合を直しました',
    /**
     * ⚠ **2026-12-01(2138)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-23 の節に原本
     */
    'カードの輪郭が、マウスの近くでネオンのように光ります',
    /**
     * ⚠ **2026-12-01(2138)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-23 の節に原本
     */
    'ログの 1 件がカードになり、情報ペインも 4 枚のカードになりました',
    /**
     * ⚠ **2026-11-30(2136)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    'ボタンの説明が、マウスの上側に出るようになりました',
    /**
     * ⚠ **2026-11-30(2130)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    'パンくずに、パスを直接打って移動できるようになりました',
    /**
     * ⚠ **2026-11-30(2132)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    'ノートの HTML ソースをコピーできるようになりました',
    /**
     * ⚠ **2026-11-30(2119)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    'マウスの戻る・進むボタンで、前に見ていたノートへ戻れるようになりました',
    /**
     * ⚠ **2026-11-30(2131)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    'ボタンの段違い・ゴミ箱の重複・見切れ・作るメニューの字を直しました',
    /**
     * ⚠ **2026-11-29(2115)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    '新しい順のログ・目次・パンくず・ペインの境目を直しました',
    /**
     * ⚠ **2026-11-29(2120)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    'S3 互換の保管先で同期できるようになりました',
    /**
     * ⚠ **2026-11-29(2115)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    'ログを新しい順で読む間のブロックの移動',
    /**
     * ⚠ **2026-11-29(2115)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    'ログの見た目を 3 段に整えました',
    /**
     * ⚠ **2026-11-29(2115)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    'ログを新しい順に並べられます',
    /**
     * ⚠ **2026-11-29(2115)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    'ログの記録の中へ追記・行の切り出し',
    /**
     * ⚠ **2026-11-28(2115)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    '選んだときの操作を 1 行にまとめました',
    /**
     * ⚠ **2026-11-28(v4.2 PR-1)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    '左のペインの上を詰め、ゴミ箱を縦のバーに置きました',
    /**
     * ⚠ **2026-11-28(2108)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    '縦のバーがマウスの近くで明るくなります',
    /**
     * ⚠ **2026-11-28(2095)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    '画面の左端に縦のバーを置きました',
    /**
     * ⚠ **2026-11-27(2095)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    '暗い配色でもペインの境目が見えやすくなりました',
    /**
     * ⚠ **2026-11-27(2095)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    '文字のボタンに薄い背景と枠線を付けました',
    /**
     * ⚠ **2026-11-27(2098)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-22 の節に原本
     */
    'クラウドドライブのフォルダを通して、端末間で自動で同期できます',
    /**
     * ⚠ **2026-11-27(2097)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '情報ペインのボタンが、ノートを選んだ直後に跳ねなくなりました',
    /**
     * ⚠ **2026-11-27(2097)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '人に渡す画像に、除いたはずのデータが入る不具合を直しました',
    /**
     * ⚠ **2026-11-27(2090)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '狭い画面の断り書きの OK ボタンが、押す前にずれなくなりました',
    /**
     * ⚠ **2026-11-27(2090)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '端末間の同期(差分ファイル)を設定で使えるようにしました',
    /**
     * ⚠ **2026-11-27(2096)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '入力欄つきテンプレートを、アプリの一覧から 1 クリックで始められます',
    /**
     * ⚠ **2026-11-27(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '記録を、同じテンプレートごとの一覧で見られます',
    /**
     * ⚠ **2026-11-27(2102)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '旧版 PKC のテンプレート zip を取り込めます',
    /**
     * ⚠ **2026-11-27(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    'テンプレートから作るに、記録のサンプルが 3 つ入りました',
    /**
     * ⚠ **2026-11-26(2084)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '入力欄に日時の欄を足しました',
    /**
     * ⚠ **2026-11-26(v4.0-PR-13)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '補完と表示の補助が入りました',
    /**
     * ⚠ **2026-11-26(v4.0-PR-12)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '行の複製・削除・見出しの段の変更・選んだ字を囲むが、どの編集の欄でも使えます',
    /**
     * ⚠ **2026-11-26(2092)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '追記の欄でも、本文の欄と同じ編集キーが使えます',
    /**
     * ⚠ **2026-11-26(2089)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    'コレクションの右のペインが「書き出す ▾」「バックアップ」「その他 ▾」に絞られました',
    /**
     * ⚠ **2026-11-26(2086)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '色ラベルの検索・取り消しと、書式の「その他 ▾」の矢印キー',
    /**
     * ⚠ **2026-11-26(#2085)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    '画面の境目が、どのモニターでも見えやすくなりました',
    /**
     * ⚠ **2026-11-26(v4.0-PR-03)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-21 の節に原本
     */
    'ノートをタブで切り替えられます',
    /**
     * ⚠ **2026-11-26(2066)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-20 の節に原本
     */
    '紙の配色・アクセントの色・字体・ノートの色ラベル',
    /**
     * ⚠ **2026-11-25(1442)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-20 の節に原本
     */
    '録音・録画のバーが小さな 1 行になりました',
    /**
     * ⚠ **2026-11-25(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-20 の節に原本
     */
    '画面録画で、相手の声と自分の声を一緒に録れます',
    /**
     * ⚠ **2026-11-24(1442)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-20 の節に原本
     */
    '録音・録画が、録っている途中でも保存されます',
    /**
     * ⚠ **2026-11-24(1442)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-20 の節に原本
     */
    '編集画面を整理しました',
    /**
     * ⚠ **2026-11-24(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-20 の節に原本
     */
    'ペインを線ではなく色の濃さと余白で分けました',
    /**
     * ⚠ **2026-11-24(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-19 の節に原本
     */
    'ボタンの見た目を変え、右のペインの操作を 4 つに整理しました',
    /**
     * ⚠ **2026-11-24(2000)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-18 の節に原本
     */
    '引用の時刻を、その場の小さなプレーヤーで聞けるようにしました',
    /**
     * ⚠ **2026-11-24(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-18 の節に原本
     */
    '文字起こしの行を、時刻つきでノートへ引用できるようにしました',
    /**
     * ⚠ **2026-11-24(779)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-18 の節に原本
     */
    '本文に既製の表を置けるようにしました(ホームノート)',
    /**
     * ⚠ **2026-11-23(1442)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-17 の節に原本
     */
    'スマホ幅と細いウィンドウでの表示を直しました',
    /**
     * ⚠ **2026-11-23(1442)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-16 の節に原本
     */
    '前の日の未完了を、押すだけで今日へ引き継げるようにしました',
    /**
     * ⚠ **2026-11-23(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-16 の節に原本
     */
    '外へ書き出す前に、渡したくない物がないか確かめるようにしました',
    /**
     * ⚠ **2026-11-23(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-16 の節に原本
     */
    '開いているノートを、差分マージや SQL で 1 手で開けるようにしました',
    /**
     * ⚠ **2026-11-23(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-16 の節に原本
     */
    '「操作を探す」で、いまの場面の操作が上に並ぶようにしました',
    /**
     * ⚠ **2026-11-23(2051)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-16 の節に原本
     */
    'リンクのない言及を、押すだけでリンクにできるようにしました',
    /**
     * ⚠ **2026-11-22(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-16 の節に原本
     */
    '右の目次で、いま読んでいる章が分かるようにしました',
    /**
     * ⚠ **2026-11-22(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-15 の節に原本
     */
    'システムの画面に「設定を探す」欄を足しました',
    /**
     * ⚠ **2026-11-22(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-15 の節に原本
     */
    'いまの時刻・日時をキー 1 つで入れられるようにしました',
    /**
     * ⚠ **2026-11-22(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-15 の節に原本
     */
    '左のペインの組み込みアプリの見た目を整えました',
    /**
     * ⚠ **2026-11-22(2018)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-15 の節に原本
     */
    'ノートの複製・フォルダの中の検索・起動できないときのバックアップ',
    /**
     * ⚠ **2026-11-22(2018)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-15 の節に原本
     */
    '表の並べ替え・¥ の計算・SQL の数の列・録音の時刻を直しました',
    /**
     * ⚠ **2026-11-22(2000)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-15 の節に原本
     */
    '打ちかけの行の控え・表の式のずれ・大きな表の取り込みを直しました',
    /**
     * ⚠ **2026-11-22(2018)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-15 の節に原本
     */
    'SQL の対象・貼り付けの待ち・2 列の位置合わせ・編集中のチェックを直しました',
    /**
     * ⚠ **2026-11-22(2018)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-15 の節に原本
     */
    '編集の後の位置・箇条書きへの追記・置換の内訳などを直しました',
    /**
     * ⚠ **2026-11-22(2018)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-15 の節に原本
     */
    'CSV の式に見える値・大きすぎる図・SQL の書き出しと DuckDB の表の扱いを直しました',
    /**
     * ⚠ **2026-11-22(2018)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-08 の節に原本
     */
    'PDF の表示が無いブラウザでは、PDF を保存するようにしました',
    /**
     * ⚠ **2026-11-22(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-08 の節に原本
     */
    '貼り付けの取り消し・PDF の並べ替え・スクロール位置を直しました',
    /**
     * ⚠ **2026-11-22(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-08 の節に原本
     */
    'フォルダの概要の「ほか N 件」がずれないようにしました',
    /**
     * ⚠ **2026-11-22(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-03 の節に原本
     */
    'ダブルクリックと、読んでいた場所への戻りを直しました',
    /**
     * ⚠ **2026-11-22(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-03 の節に原本
     */
    '保存に時間がかかっても、画面がずれなくなりました',
    /**
     * ⚠ **2026-11-22(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-11-03 の節に原本
     */
    '右のペインの書き出しを「書き出す ▾」にまとめました',
    /**
     * ⚠ **2026-11-22(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-29 の節に原本
     */
    'コマンドシェルと、2 ペインのコマンドライン',
    /**
     * ⚠ **2026-11-22(2000)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-29 の節に原本
     */
    '音源分離(試験的)と、文字起こしの無音の扱い',
    /**
     * ⚠ **2026-11-21(2021)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-29 の節に原本
     */
    'ノートのピン留め、注意書きのボタン、貼り付けの知らせ',
    /**
     * ⚠ **2026-11-21(2015)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-29 の節に原本
     */
    'PC のフォルダとの定期同期と、長い一覧の軽さ',
    /**
     * ⚠ **2026-11-21(671)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-29 の節に原本
     */
    '予定の終日、PKC2 形式の書き出し、取り込みのやめる',
    /**
     * ⚠ **2026-11-21(2000)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-27 の節に原本
     */
    '字幕の書き出しと、文字起こしの終わりの時刻',
    /**
     * ⚠ **2026-11-21(2002)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-27 の節に原本
     */
    'ワークスペース・章の切り出し・担当・ログの月',
    /**
     * ⚠ **2026-11-21(2002)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-27 の節に原本
     */
    'ファイルをドラッグしている間の表示と、連絡先タブの置き場',
    /**
     * ⚠ **2026-11-21(2002)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-27 の節に原本
     */
    '題名で指すリンクと、検索・ヘルプのキー操作',
    /**
     * ⚠ **2026-11-21(2002)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-27 の節に原本
     */
    '新しい組み込みアプリ(テキスト整形・計算スクラッチパッド・差分マージ)',
    /**
     * ⚠ **2026-11-21(2002)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-26 の節に原本
     */
    'ノートの入力欄と、SQL・書き出しの直し',
    /**
     * ⚠ **2026-11-21(2001)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-26 の節に原本
     */
    '打ちながら記法やリンクを入れられるように',
    /**
     * ⚠ **2026-11-21(2001)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-25 の節に原本
     */
    '細かな直し(Office のメニュー・マニュアル・表示の崩れ)',
    /**
     * ⚠ **2026-11-21(2001)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-25 の節に原本
     */
    '選んだノートだけを PKC3 入り HTML にして渡せるように',
    /**
     * ⚠ **2026-11-21(2001)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-25 の節に原本
     */
    '選んだノートだけの書き出し・保存した検索・印刷の目次ができました',
    /**
     * ⚠ **2026-11-21(1982)に、いちばん古い 1 件が枠から出た**(色ラベルの検索とモニタの境目を同じ日に足した)。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-25 の節に原本
     */
    '録ったものを仕上げる道具が増えました',
    /**
     * ⚠ **2026-11-21(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-25 の節に原本
     */
    'Office の右クリックメニューで字のキーが効くように',
    /**
     * ⚠ **2026-11-21(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-25 の節に原本
     */
    '長いノートの編集に入るのが速く',
    /**
     * ⚠ **2026-11-20(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-25 の節に原本
     */
    'PDF の 1 ページ目と plotly・React の図が描けます',
    /**
     * ⚠ **2026-11-20(1985)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-25 の節に原本
     */
    '関係グラフ・カンバン・計った時間の一覧',
    /**
     * ⚠ **2026-11-20(1985)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-25 の節に原本
     */
    '持ち運び用 HTML で、入れた直後に閉じても消えないように',
    /**
     * ⚠ **2026-11-20(1985)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-25 の節に原本
     */
    'PC タブでサブフォルダに入れるように',
    /**
     * ⚠ **2026-11-20(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-25 の節に原本
     */
    '本文のタグの集約・書き出しのアイコン・SQL の COPY',
    /**
     * ⚠ **2026-11-20(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-19 の節に原本
     */
    '追記欄を 1 つの枠にまとめる',
    /**
     * ⚠ **2026-11-19(1982)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    'Office を閉じた直後に開き直す',
    /**
     * ⚠ **2026-11-18(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    'ノートの中を探す欄',
    /**
     * ⚠ **2026-11-18(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '多くのノートを一度に移すときの速さ',
    /**
     * ⚠ **2026-11-18(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    'SQL の書き出し先・連絡先の宛先・透明な画像',
    /**
     * ⚠ **2026-11-17(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '入力の手助けと、前書きの日付の時刻',
    /**
     * ⚠ **2026-11-16(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '大きい文字・Office の一時保存・Word の書き出しの直し',
    /**
     * ⚠ **2026-11-16(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    'タグの絞り込み・時間の記録・閲覧用 HTML の直し',
    /**
     * ⚠ **2026-11-16(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '本文の検索で字の違いをそろえる',
    /**
     * ⚠ **2026-11-16(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    'バックアップと取り込みで戻す物の直し',
    /**
     * ⚠ **2026-11-16(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '取り込みの入口の直し',
    /**
     * ⚠ **2026-11-16(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '記法と章へのリンクの直し',
    /**
     * ⚠ **2026-11-15(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '付箋・アプリ・連絡先の直し',
    /**
     * ⚠ **2026-11-15(1966)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    'AI の書き足しの知らせと、ノートを作るキーの変更',
    /**
     * ⚠ **2026-11-15(1442)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '別ウィンドウと複数のタブの直し',
    /**
     * ⚠ **2026-11-15(1163)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '2 ペインと録音の直し',
    /**
     * ⚠ **2026-11-15(1163)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '狭い画面と、PDF・Office の直し',
    /**
     * ⚠ **2026-11-15(1163)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '設定とフォルダの直し',
    /**
     * ⚠ **2026-11-15(1163)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-18 の節に原本
     */
    '書き出しの見え方と、添付のファイルの差し替え',
    /**
     * ⚠ **2026-11-15(1163)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'メッセージとお知らせの直し',
    /**
     * ⚠ **2026-11-15(1163)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '元に戻すとゴミ箱の直し',
    /**
     * ⚠ **2026-11-08(1947)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '添付の表示と、紙や Word に出す図の配色',
    /**
     * ⚠ **2026-11-08(1934)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '予定表の週の始まりと、日をまたぐ予定',
    /**
     * ⚠ **2026-11-08(1929)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'チェック・その場の計算・種類を変える',
    /**
     * ⚠ **2026-11-03(0)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'Mac とブラウザに合わせたショートカットキー',
    /**
     * ⚠ **2026-11-03(1930)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '予定の日付の書き方を広く読む',
    /**
     * ⚠ **2026-11-03(1029)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '左の一覧が、開いたノートに付いていく',
    /**
     * ⚠ **2026-10-29(274)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '本文を書くときの手助けの直し',
    /**
     * ⚠ **2026-10-29(674)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '右のペインの直し',
    /**
     * ⚠ **2026-10-29(1377)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '一覧の並び順の直し',
    /**
     * ⚠ **2026-10-29(1455)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '全角と半角をそろえて探す',
    /**
     * ⚠ **2026-10-29(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '起動中の表示と、いくつかの言葉の直し',
    /**
     * ⚠ **2026-10-27(1447)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '録音は録り始めたノートに入ります',
    /**
     * ⚠ **2026-10-27(1455)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '音量をそろえる・左右を少し混ぜる',
    /**
     * ⚠ **2026-10-27(1380)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '注釈をページに書き込んで保存',
    /**
     * ⚠ **2026-10-27(1174)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '動画から音だけ・絵だけを取り出す',
    /**
     * ⚠ **2026-10-27(1230)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'PDF の画面の小さな直し',
    /**
     * ⚠ **2026-10-26(1456)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '左のペインのボタンを 1 段にそろえました',
    /**
     * ⚠ **2026-10-26(1449)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '2 ペインと PDF の使い勝手',
    /**
     * ⚠ **2026-10-25(1891)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '保存・予定・取り込みの使い勝手',
    /**
     * ⚠ **2026-10-25(1038)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '予定と一覧の使い勝手',
    /**
     * ⚠ **2026-10-25(1038)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '画像と添付・毎日の記録の使い勝手',
    /**
     * ⚠ **2026-10-25(952)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '表と板の使い勝手',
    /**
     * ⚠ **2026-10-25(1360)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'バックアップの取り込みの見え方',
    /**
     * ⚠ **2026-10-25(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'タグとテンプレートの使い勝手',
    /**
     * ⚠ **2026-10-25(528)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'ゴミ箱と置換の使い勝手',
    /**
     * ⚠ **2026-10-25(281)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'ノートのリンクと書き出しの使い勝手',
    /**
     * ⚠ **2026-10-25(1589)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'スマートフォンと別のウィンドウの使い勝手',
    /**
     * ⚠ **2026-10-25(215)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '写真とファイルを入れるときの使い勝手',
    /**
     * ⚠ **2026-10-25(1891)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '予定と連絡先の使い勝手',
    /**
     * ⚠ **2026-10-19(1890)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '操作を探す・ショートカットキーの使い勝手',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '検索と設定の使い勝手',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'ノートを作る・題名を変えるときの使い勝手',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'PDF ビューアの使い勝手',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'SQL の画面とつながりの図の直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '表の式の直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'SQL の結果の表示の直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'Office の保存と読み込み直しの直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'AI の道具の直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'ダイアログとキーボード操作の直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '戻る・進むと最近開いたノートの直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '複数のタブで開いたときの保存の直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'テンプレートと変数の直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '文字起こしと画像の貼り付けの直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '目次とノートへのリンクの直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'ペインの幅とタグの色の直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'タイマーの記録と付箋の直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'システムのメッセージの直し',
    /**
     * ⚠ **2026-10-18(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '取り込みとバックアップの戻しの直し',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '探すの結果と一覧の複数選択の直し',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'PDF の検索とヘルプへ戻る位置の直し',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '起動タイルと別ウィンドウの直し',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '2 ペインとスマートフォルダの直し',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'タグと置換の直し',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '設定とショートカットキーの直し',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '表と計算の直し',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '本文の編集の直し',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'ゴミ箱と履歴の直し',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '添付と画像の表示の直し',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '予定表の繰り返しと全角の空白',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'PDF で書き出すときの章の埋め込み',
    /**
     * ⚠ **2026-10-17(1852)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '書き出しとコピーの直し',
    /**
     * ⚠ **2026-10-17(1163)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '横に並べたノートを降ろしたときのメモリ',
    /**
     * ⚠ **2026-10-17(952)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '横に並べたノートの切り替えと脚注',
    /**
     * ⚠ **2026-10-17(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '読み上げとキーボードでの操作',
    /**
     * ⚠ **2026-10-17(952)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'マニュアルの中を探す',
    /**
     * ⚠ **2026-10-17(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '左の一覧の操作',
    /**
     * ⚠ **2026-10-17(1621)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '変数を使った見出しと前書き',
    /**
     * ⚠ **2026-10-17(1626)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '編集中の変数と、章の埋め込み',
    /**
     * ⚠ **2026-10-17(1632)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'とても長い 1 行の表示',
    /**
     * ⚠ **2026-10-17(1635)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'メッセージと複数のタブ',
    /**
     * ⚠ **2026-10-17(1640)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '設定の保存と、複数のタブ',
    /**
     * ⚠ **2026-10-17(1662)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '引用や箇条書きの中のコードのブロック',
    /**
     * ⚠ **2026-10-17(1643)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'ファイルの取り込みの直し',
    /**
     * ⚠ **2026-10-17(1645)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '別ウィンドウにファイルをドロップしたとき',
    /**
     * ⚠ **2026-10-17(1646)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    '「操作を探す」の呼び名',
    /**
     * ⚠ **2026-10-17(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'ノートの表示の直し',
    /**
     * ⚠ **2026-10-17(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-17 の節に原本
     */
    'バックアップの書き出しと取り込みの直し',
    /**
     * ⚠ **2026-10-17(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'SQL で調べる画面のボタンの並びの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'ノートを書く画面の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '予定表と情報ペインの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '組み込みアプリとのやりとりの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'Office で開く添付の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '予定の知らせと録ったものの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'スマホの画面の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '連絡先と板の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '図と書き出しの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '編集の履歴とつながりの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '2 ペインの右クリックと移動の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '2 ペインのカーソルとマニュアルの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'SQL で調べる画面と表の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '別ウィンドウの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'まとめての操作の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'メッセージと処理の記録の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '添付と PDF の閲覧の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '設定の保存と容量不足の案内の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '編集欄の入力補助の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '一覧の並べ替えと探す画面の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '予定表の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'キー操作の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'ノート間のリンクの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '取り込みとタグの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '右のペインと目次の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '探した語の色付けの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'チェック項目・番号付きリスト・記録の取り込みの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'Office の保存と、指で触る端末の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'フォルダの並べ替えと移動の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '追記と見出しの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '録音と再生の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '連絡先とアプリの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '別のタブの保存が届くようにした直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    'PDF の図とシステムの設定の直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-16 の節に原本
     */
    '書き出しの直し',
    /**
     * ⚠ **2026-10-16(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    'ゴミ箱まわりの直し',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    'ブロックの閉じ・日本語の強調・画像の直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    'スマートフォルダの直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    '2 ペインのカーソルと SQL の画面の直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    'キーボード操作と添付の表示の直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    '予定の書き出しと更新まわりの直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    'リンクとタグの直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    'スタック・付箋・表・メッセージの直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    '取り込みの直し(タグ・日時・文字コード)',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    'ショートカットキーの割り当ての直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    '別のタブで編集中のノートへの添付',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    '図と画像まわりの直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    '指での操作の直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    'Office で手元のファイルを保存したときの直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    '複数のタブ・ウィンドウで使うときの直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    'バックアップ・作り直し・本文の表示の直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    '連絡先・起動タイル・録音の直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    '並べた枠・検索・予定の足し先の直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    '予定・タグ・書式バー・その場計算の直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-15 の節に原本
     */
    'PowerPoint の取り込みと Word の書き出しを直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '予定のお知らせとタイマーの記録を直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '表の Tab と、円グラフの色を直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'テンプレートの短縮語と「すべて置換」を直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '編集中に別の所で変えた名前が、保存で元に戻らないようにしました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'リンクを押して開けなかったときの案内を直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '外部からの書き込みと、SQL の画面を直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '保存データに問題があるときのバックアップに、つながりと履歴も入れます',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '設定ファイルの読み込みと、PDF の書き出しを直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '保存できたか分からないときに、そう伝えるようにしました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'メッセージに名前や図の原文が残らないようにしました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'ノートの保存データを作り直したときの添付と履歴',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'ショートカットキー・フォルダの移動・付箋の直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '書き出しの欠け・2 つのタブ・押した行の確かめ',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '検索の結果・予定・計算・太字の直し',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '章の欄やコードブロックの欄に打った字も、タブを閉じても戻せます',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '録音中のタブを閉じる確認 / Office の古い保存',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '予定表と連絡先を直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '履歴から戻すときの動きを直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '添付・参照元・取り込みの知らせを直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '取り込みとゴミ箱の「元に戻す」を直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'タグの名前の変更で、外せなかった件数が消えないようにしました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '整理案と「元に戻す」で、動かなかった分を言うようにしました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '改行の種類が混ざったノートでチェックしても、ほかの行を変えないようにしました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '書式ボタン・日本語入力・チェックの不具合を直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '設定ファイルの取り込みと書き出しで、入らなかった分を言うようにしました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '取り込みと置き換えで字を壊さないようにしました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '同じ PKC を複数のタブで開いたときの 2 つの不具合を直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '「使われていない添付」の整理で、使っている添付を消さないようにしました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'ゴミ箱から戻すときの 3 つの不具合を直しました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'バックアップを取り込み直しても、履歴とノートへのリンクが残るようにしました',
    /**
     * ⚠ **2026-10-17(1648)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '追記欄に打ちかけた字が、別のノートへ移っても消えないようにしました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '押す先のボタン名を、実際の画面の字に合わせました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'スマホの操作と、保存の失敗の案内を直しました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'お知らせとヘルプの説明を実際に合わせました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '添付と左のペインの字を、実際の動きに合わせました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'スマートフォルダ・図・添付の読み込みで、出る理由を実際に合わせました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '予定表と計算の案内を、画面の動きに合わせました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'PDF ビューアの案内と、うまく開けないときの出方を直しました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '付箋とスタックの操作を、実際の動きに合わせました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '表の形変え・セルの確定・PC のフォルダの案内を直しました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    '操作を探すの「押せない理由」と、探す言葉を直しました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-14 の節に原本
     */
    'Office まわりの案内と保存の字を直しました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'グラフ・差し込み・別ウィンドウの章の字を実際の動きに合わせました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'ノートの編集まわりの字を、実際の画面に合わせました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'フラグと「メッセージを書き出す」の説明を直しました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '取り込み・探す・SQL の案内を直しました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '録音・画面録画と別のウィンドウの案内を、実際の動きに合わせました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '履歴・ゴミ箱・タグ・つながりの直し',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '書き出しと取り込みの案内を、実際の動きに合わせました',
    /**
     * ⚠ **2026-10-15(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '書式バーの Ctrl+Z と、予定・チェックまわりの直し',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '追記・章の編集・保存失敗の案内を直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '目次と読み進みまわりの字を、実際の動きに合わせました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'スマートフォルダの案内を、画面に合わせて直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '画像に描き込む:編集中でも保存でき、保存後は「開く」で移れます',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'PKC3 入り HTML の保存場所と、更新まわりの案内を直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'アプリの一覧の案内を直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'ノートを作るボタンとリンクの案内が、行き先を言うようになりました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '並べ替えとゴミ箱の案内を分かりやすくしました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'メッセージに、添付の名前や題名が書き込まれないようになりました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'キーボードだけで、右クリックのメニューと画像の拡大を使いやすくしました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '書式ボタンの説明と、編集中の「番号を振り直す」を直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '閲覧用 HTML と右のペインを直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '書き方を直すと確実に表示される場合の案内が、分かりやすい日本語になりました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'タグの付け替えと、取り込み・検索まわりの案内を足しました',
    /**
     * ⚠ **2026-10-14(1728)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'SQL の結果のコピーと、ヘルプ・Office まわりの案内を足しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '2 ペインの選択とコピー',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '図・コード・印刷の知らせ',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '履歴から戻した直後の「元に戻す」・編集をやめる前の確認ほか',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '集計・探す・SQL・Office・編集中の断りの案内を、分かりやすくしました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '失敗の知らせに出る英語を日本語にしました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '失敗の知らせから「Error:」をなくしました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '予定・その場で計算の字を直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '自分のパソコンで動かす・アラーム・PC のフォルダの字を直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '段組み・スタック・ショートカットキーの字を直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'メッセージと起動の知らせを直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '図・画像・リンクの表示の字を直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '設定を保存できないときに言います',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '「PDF で書き出す」の断りの字を直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '章を編集中の断りの字を直しました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '探す・取り込む・タグの知らせを直しました',
    /**
     * ⚠ **2026-10-14(1635)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'アプリの一覧の説明を、開く先に合わせました',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '履歴の言い方の直し',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'ヘルプの直し',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '集計の直し',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'スマホの情報ページの断りとマニュアル',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'SQL のエラーの言い方',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '2 ペインのコピーと名前の直し',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'Office 表示の案内の直し',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '操作を探すの直し',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '容量の内訳とメッセージの知らせ',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '予定表の知らせる時間の名前',
    /**
     * ⚠ **2026-10-14(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'ノートのリンクとゴミ箱の知らせ',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '添付の知らせの直し',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '置換の案内の直し',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '書き出しの知らせの直し',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'テンプレートの一覧の案内',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'フォルダの整理の知らせ',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '録音・録画の一覧の直し',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'PDF ビューアの検索と、案内の字の直し',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '表の行・列と、板の付箋の直し',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'ショートカットキーの説明と、割り当ての断りの字を直しました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '別のウィンドウが塞がれたときの案内を直しました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '作ったノートの題名が、既にある題名と重ならないようにしました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '予定の知らせと連絡先の直し',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '添付と取り込みの案内の字を直しました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '検索まわりの案内の字を、実際の動きに合わせました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '閲覧用 HTML の中で、ノートへのリンクが効くようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '見つからないノートへのリンクと、書き出しで入らなかった物の字をそろえました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '置き換えた結果と、履歴から戻したことを知らせます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'タグの候補が、本文に書いたタグにも追いつくようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    'バックアップを取り込んだ後も、取り消せるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '添付を消せないときに、理由が出るようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '予定と連絡先の欄で Enter を押すと足せる',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-13 の節に原本
     */
    '黙っていた所で、理由が出るようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '「今日」の書き始めと、ゴミ箱へ移すときの元に戻すができました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    'SQL の結果を Parquet で書き出せます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    'PDF ビューアに「付箋」と「ペン」が加わりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '予定表の「月」のウィンドウが、同じ月で 2 枚開かなくなりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '板の小さな不具合を 4 つ直しました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '予定表に「月」の大きなカレンダーと「印刷」が加わりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    'PDF を足すとき、添付からも選べるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '予定表に、知らせる時間と、見逃した予定の知らせが加わりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '5,000 行を超える長いノートを開く待ちを短くしました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '「操作を探す」の各行に、何の操作かの名前が出ます / 選択範囲をコピーも呼べます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '予定表の予定に、色の縦線が付き、ノートごとに出し入れできます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '操作を探すで、録音の切り出しなども呼べます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    'SQL の構造の図に「高さ」ボタンが付きました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '添付ノートの「すべて置換」が、見えない設定の行を書き換えなくなりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    'PDF のページを、別の PDF の後ろに足せるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    'PKC3 入り HTML の大きい添付も速く開きます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    'PKC3 入り HTML の大きいファイルが速く開きます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    'PKC3 入り HTML で、保存前に閉じようとすると確認します',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '予定を足すとき、別のタブの編集を確かめます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '左の探す欄からも、打っていた場所に入れられます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    'SQL の構造の図を、矢印キーで辿れるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '操作を探すで、図やアイコンも打っていた場所に入れられます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    'ほかのタブで編集中のノートへは、追記が通らなくなりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '「すべて置換」の結果が、編集欄にすぐ映るようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    'PowerPoint に出した板で、回転とグループが残ります',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-12 の節に原本
     */
    '操作を探すで、SQL・録音・ゴミ箱・検索などの操作も呼べます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '板の付箋を回せるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '板の付箋の中のチェックを、板の上で押せるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '操作を探すで、ノートや予定の操作も呼べます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'PDF にハイライトを付けられるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '板の上から、置いたノートに書き足せるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '板の付箋をグループにして、まとめて動かせるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '板の付箋の文字の大きさを変えられるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '埋め込み先のページの AI を許すページを、画面で追加できます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '板の線に矢じりを付けられるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '.ics を予定として取り込めるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '予定を .ics で書き出せるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'ログの行と章のリンクをコピーできます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'ノートと添付のリンクをコピーできます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'ノートの Markdown 書き出しが右のペインにも並びました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '長いノートで、保存と取り消しのあと本文の表示が戻るのが速くなりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '段組みで続けてスクロールできるように',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '予定の繰り返しに、隔週と曜日の列が加わりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '他のアプリで注釈を付けた PDF も、ページを編集できるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'PKC3 入り HTML を、そのまま取り込めるようになりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'PowerPoint で書き出した板を、取り込み直せます',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'PDF ビューアで、選んだページだけを別の PDF にできるようになりました',
    /**
     * ⚠ **2026-10-13(1640)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'テンプレートから板を置く・付箋の位置と大きさを数で入れる',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '画像への描き込みに、文字とモザイクが加わりました',
    /**
     * ⚠ **2026-10-13(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '組み込み先のページの AI が、ノートのツールを使えます',
    /**
     * ⚠ **2026-10-12(1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '予定表の「日」と「週」に祝日の名前が出て、「出すもの」に隠れている件数が付きました',
    /**
     * ⚠ **2026-10-12(918)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '長いノートで図が多いとき、打っている間の引っかかりを減らしました',
    /**
     * ⚠ **2026-10-12(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '録音に波形が出て、ドラッグで切り出す範囲を選べます',
    /**
     * ⚠ **2026-10-12(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '予定表に祝日と土日の色が付き、切り替えが「出すもの」にまとまりました',
    /**
     * ⚠ **2026-10-12(529)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '動画を手前の区切りから切るとき、何秒早くなるかが確認に出るようになりました',
    /**
     * ⚠ **2026-10-12(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '長いノートを、ホイールでなめらかに読めるようになりました',
    /**
     * ⚠ **2026-10-12(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '画面収録の動画を、押した所ぴったりから切り出せるようになりました',
    /**
     * ⚠ **2026-10-12(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '画面収録の動画も前後を削れます',
    /**
     * ⚠ **2026-10-12(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '画像に線や矢印を描き込んで、新しい画像として保存できるようになりました',
    /**
     * ⚠ **2026-10-12(582)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '保存していない編集を、次に開いたときに戻せるようになりました',
    /**
     * ⚠ **2026-10-12(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'PDF ビューアで、ページを並べ替え・回転・外して保存できるようになりました',
    /**
     * ⚠ **2026-10-12(582)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '画面収録を、あとで前後を削りやすい形で保存します',
    /**
     * ⚠ **2026-10-12(918)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'ノートもブックマークに入れられるようになりました',
    /**
     * ⚠ **2026-10-12(1579)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '予定表の「日」と「週」が使いやすくなりました',
    /**
     * ⚠ **2026-10-12(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'Web や Word から貼った字の変換が、メッセージに残るようになりました',
    /**
     * ⚠ **2026-10-12(1416)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    'PDF ビューアの左に、ページの一覧が出るようになりました',
    /**
     * ⚠ **2026-10-12(1416)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '暗い配色のままでも、印刷は白い紙に濃い字で出ます',
    /**
     * ⚠ **2026-10-12(1589)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '配色に「OS に合わせる」を足しました',
    /**
     * ⚠ **2026-10-12(529)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-11 の節に原本
     */
    '図の多い長いノートで、別のノートを選んでから戻っても、読んでいた場所に戻ります',
    /**
     * ⚠ **2026-10-12(582)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '音声認識が、小さな雑音の「くり返し」を字にしなくなりました',
    /**
     * ⚠ **2026-10-12(918)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    'タグに好きな色を付けられます',
    /**
     * ⚠ **2026-10-12(582)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '別のノートの章を、本文の中に表示できます',
    /**
     * ⚠ **2026-10-12(529)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    'ログを日付ごとにまとめて折りたためます',
    /**
     * ⚠ **2026-10-12(1579)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    'Markdown を PC のフォルダに書き出せます',
    /**
     * ⚠ **2026-10-12(530)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    'ノート 1 件を Markdown で書き出せます',
    /**
     * ⚠ **2026-10-12(582)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    'DuckDB の「時間がかかります」は、読み込むときだけ出ます',
    /**
     * ⚠ **2026-10-11(530)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '配色に「レトロ」が増えました(試用中)',
    /**
     * ⚠ **2026-10-11(529)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '表の中では、編集のバーに「Tab で次のセル」と出ます',
    /**
     * ⚠ **2026-10-11(582)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '予定の「日」「週」で、空いた場所をドラッグして予定を作れます',
    /**
     * ⚠ **2026-10-11(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '追記の欄が、打った行数に合わせて広がります',
    /**
     * ⚠ **2026-10-11(529)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '画面録画も、開いたら最後まで飛べます',
    /**
     * ⚠ **2026-10-11(530)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '予定の時刻を、目盛りの上でドラッグして変えられます',
    /**
     * ⚠ **2026-10-11(530)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '予定に「週」の見せ方ができました',
    /**
     * ⚠ **2026-10-11(1407)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '予定に「日」の見せ方を足しました',
    /**
     * ⚠ **2026-10-11(530)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    'Office の上のバーに閉じた文書の名前が残らないようにしました',
    /**
     * ⚠ **2026-10-11(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '図が描かれないまま残ることがあったのを直しました',
    /**
     * ⚠ **2026-10-11(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '長いノートのスクロールを少し軽くしました',
    /**
     * ⚠ **2026-10-11(1559)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    'ホワイトボードで動かしている板が戻らなくなりました',
    /**
     * ⚠ **2026-10-11(0)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    'ブラウザの AI が、ノートの末尾に書き足せます',
    /**
     * ⚠ **2026-10-11(0)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '図の多い長いノートを開いた後の重さを短くしました',
    /**
     * ⚠ **2026-10-11(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    'タグの角括弧と、表の Tab 移動を直しました',
    /**
     * ⚠ **2026-10-11(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '長いノートで打つのが速くなり、板は離した位置のまま見えます',
    /**
     * ⚠ **2026-10-11(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-10 の節に原本
     */
    '図の多い長いノートで、別のノートから戻ると読んでいた場所に戻ります',
    /**
     * ⚠ **2026-10-11(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-09 の節に原本
     */
    '長いコードを折りたたんであるノートで、追記や保存のたびに画面が飛ばなくなりました',
    /**
     * ⚠ **2026-10-11(1416)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-08 の節に原本
     */
    'ほぼ無音の録音は、文字にする前に止まります',
    /**
     * ⚠ **2026-10-11(530)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-08 の節に原本
     */
    'マニュアルの別ウィンドウを「操作を探す」から開けます',
    /**
     * ⚠ **2026-10-11(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-08 の節に原本
     */
    '文字起こしを字幕ファイル(.srt)で書き出せます',
    /**
     * ⚠ **2026-10-11(529)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-07 の節に原本
     */
    'ブラウザの AI がノートを探す・作るツールを、フラグで試せるようになりました',
    /**
     * ⚠ **2026-10-11(683)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-07 の節に原本
     */
    'Office の一式を消す前の確認と、Office のウィンドウを閉じるときの確認が加わりました',
    /**
     * ⚠ **2026-10-11(1407)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-07 の節に原本
     */
    '横に並べて読む画面の呼び方を「スタックのノート」に揃えました',
    /**
     * ⚠ **2026-10-11(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-06 の節に原本
     */
    '画面・マニュアル・お知らせの言葉を、一般的な用語に揃えました',
    /**
     * ⚠ **2026-10-11(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-06 の節に原本
     */
    'Word / Excel の添付の案内が、Office で開く方法を指すようになりました',
    /**
     * ⚠ **2026-10-11(1232)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-04 の節に原本
     */
    '録音のノートの再生機が、スクロールしても見え続けるようになりました',
    /**
     * ⚠ **2026-10-11(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-04 の節に原本
     */
    'Office で画像をコピーできないとき、理由が出るようになりました',
    /**
     * ⚠ **2026-10-11(683)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-04 の節に原本
     */
    '文字起こしの時刻を押すと、その位置から再生できるようになりました',
    /**
     * ⚠ **2026-10-11(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-04 の節に原本
     */
    '文字起こしが 1 行ずつ時刻つきになりました',
    /**
     * ⚠ **2026-10-11(683)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-04 の節に原本
     */
    '保存していない Office の編集を戻す確認の字を直しました(ほか 1 件)',
    /**
     * ⚠ **2026-10-11(683)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    '文字起こしの一式の提供を始めました',
    /**
     * ⚠ **2026-10-11(683)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    'Office で保存せずに閉じた編集を、次に開くときに戻せるようになりました',
    /**
     * ⚠ **2026-10-11(1376)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    '最近使った操作は押せる物だけが出て、「操作を探す」にも同じ一覧が出るようになりました(ほか 4 件)',
    /**
     * ⚠ **2026-10-11(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    'PDF ビューア: 1 度読み込めればオフラインでも使え、使わないときは処理を止めます',
    /**
     * ⚠ **2026-10-11(683)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    'SQL: .sqlite を DuckDB で調べるとき、全文検索の表も「読み込めなかった表」として名前が出ます(前のお知らせの訂正 1 件)',
    /**
     * ⚠ **2026-10-11(1377)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    'SQL: .sqlite を DuckDB で調べるとき、読み込めなかった表と型の丸めが見えるようになりました',
    /**
     * ⚠ **2026-10-11(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    '.sqlite を DuckDB で調べるときの直し(大きい行・小数・表が多いファイル)',
    /**
     * ⚠ **2026-10-11(1379)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    'DuckDB で調べる対象でも、構造ノートと ER 図が出るようになりました',
    /**
     * ⚠ **2026-10-11(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    '画面下の知らせと付箋の色の直し',
    /**
     * ⚠ **2026-10-11(1387)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    '.sqlite の添付を DuckDB でも調べられるようになりました',
    /**
     * ⚠ **2026-10-11(1386)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    '板の枠の中の SQL は案内を出し、幅の無いブロックは画面の幅で止まります',
    /**
     * ⚠ **2026-10-11(1525)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    '画面下の結果の知らせは数秒で消え、進行中は決まった場所に出ます',
    /**
     * ⚠ **2026-10-10(1446)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    '板の付箋と線に、色と太さを付けられるようになりました',
    /**
     * ⚠ **2026-10-10(1457)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    '予定に時刻の幅(14:00..15:00)を書けるようになりました',
    /**
     * ⚠ **2026-10-10(1459)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    '探す欄に > だけを打つと、最近使った操作が先頭に出ます',
    /**
     * ⚠ **2026-10-10(1441)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-03 の節に原本
     */
    '差し込んだ図の下に、原文が残らなくなりました',
    /**
     * ⚠ **2026-10-10(1455)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '画面下の知らせ: 読み上げは知らせだけ / 失敗は未読に数える / 既読の後の再発は新しい 1 件',
    /**
     * ⚠ **2026-10-10(1440)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    'PDF のウィンドウ: 返事が来ないときは知らせる / 引用できてから知らせる / 2 回押しても 1 つ',
    /**
     * ⚠ **2026-10-10(682)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    'Office の編集中の内容の一時保存: ファイルごとに分ける / 日本語入力の変換中と Ctrl+S の直後はしない / 失敗したらやり直す',
    /**
     * ⚠ **2026-10-10(1458)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '履歴の +N −M の向きを揃える / 書き戻しの確認中に変わったら書かない / 大きいファイルの理由',
    /**
     * ⚠ **2026-10-10(1451)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '画面下の知らせが「メッセージ」にも残る / 進行中の字が失敗後に残らない / 読み上げ',
    /**
     * ⚠ **2026-10-10(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '履歴の版を、別の版や PC のファイルと左右でくらべられる(字単位の強調つき)',
    /**
     * ⚠ **2026-10-10(1443)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    'Office の編集中の内容を、打つのをやめた 3 秒後に一時保存する',
    /**
     * ⚠ **2026-10-10(952)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '元ファイルへ書き戻す前に、ファイルとノートの違いを確認の画面で見られる',
    /**
     * ⚠ **2026-10-10(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '添付の PDF を PKC3 の PDF ビューアで読み、字を選んでノートへ引用できる(設定で選んだ人だけ)',
    /**
     * ⚠ **2026-10-10(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '計算: 上の行の名前を参照できる / 合計=',
    /**
     * ⚠ **2026-10-10(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '選んだ字を整える 5 つ(改行を詰める / 全角→半角 / 半角カナ→全角 / 空行を減らす / 記号を外す)',
    /**
     * ⚠ **2026-10-10(1363)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '保存領域: 「縮める」ボタン',
    /**
     * ⚠ **2026-10-10(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '探す: 左のペインで絞って行を押しても一致した所へ送る',
    /**
     * ⚠ **2026-10-10(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '添付の改名を F2 でも / 書き込み中の「離れますか」',
    /**
     * ⚠ **2026-10-10(1499)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    'PC タブ: 外で変わったことを知らせる / 更新と別のフォルダ / 設定行だけの本文',
    /**
     * ⚠ **2026-10-10(1407)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    'Office の確認・表の見出し・板の 200 枚',
    /**
     * ⚠ **2026-10-10(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    'PKC3 入り HTML: 読み戻せないときに理由を出す',
    /**
     * ⚠ **2026-10-10(1428)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    'PC タブ: 行頭に種類の絵、行の揃い',
    /**
     * ⚠ **2026-10-10(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    'PC タブ: 一覧でファイルの中身を読まない',
    /**
     * ⚠ **2026-10-10(1490)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '板の枠の重複 / 画像のメモリ / 板の中身の入れ替わり / Office の確認の Escape を直しました',
    /**
     * ⚠ **2026-10-09(1467)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '大きな書き込みの途中でタブが閉じても、次に開いたとき元へ戻るようにしました',
    /**
     * ⚠ **2026-10-08(1446)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '黙って増える・押せない・残る 6 件を直しました(PC タブ / 添付 / 板 / 選択の字数 / 色の見本)',
    /**
     * ⚠ **2026-10-08(1452)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '図(mermaid)のライブラリを新しいバージョンに更新しました。配置が少し変わります',
    /**
     * ⚠ **2026-10-08(1447)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '本文が空のときは、元ファイルへ書き戻しません',
    /**
     * ⚠ **2026-10-07(1407)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '表の見出しは 1 回押すと並べ替えだけ。編集は 2 回押すか ✎ から',
    /**
     * ⚠ **2026-10-07(1363)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '板に置いたノートの図と画像が、板の上でそのまま見えます',
    /**
     * ⚠ **2026-10-07(1389)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    'Office のウィンドウに保存していない変更があるとき、別の文書を開く前に確かめます',
    /**
     * ⚠ **2026-10-06(言葉の総直し)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '添付の名前を変えると、ダウンロードのファイル名も一緒に変わります',
    /**
     * ⚠ **2026-10-06(1363)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '色の書き換えの知らせ / 日数の前提 / 空フォルダの入口 / ショートカットの案内 / 答えの表のコピー',
    /**
     * ⚠ **2026-10-04(1232)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '左のペインに「PC」のタブ: パソコンのフォルダを選んで、中のファイルを取り込んで開けます',
    /**
     * ⚠ **2026-10-04(121)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '押しても何も起きなかった所 4 か所に、反応が付きました',
    /**
     * ⚠ **2026-10-04(1232)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '録った音をこの端末の中だけで文字にする仕組みの、土台が入りました(部品はまだ配布していません)',
    /**
     * ⚠ **2026-10-04(#1232)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '書き続けたあと手を止めると、検索の索引を自動で片づけるようになりました',
    /**
     * ⚠ **2026-10-04(#1228 / #274)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '本文が空行で始まるとき、先頭の行を取り違える 3 つの操作を直しました',
    /**
     * ⚠ **2026-10-03(#772)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '本文に SQL の答えを表で埋め込めるようになりました',
    /**
     * ⚠ **2026-10-03(#1228)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '添付の画面で PDF や画像が文字の羅列で出なくなり、添付ノートの編集は説明だけ書く形になりました',
    /**
     * ⚠ **2026-10-03(#274 / #855 / #1017 / #530 / #682)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '本文の色コードの左に色の見本が出て、押して色を選び直せるようになりました',
    /**
     * ⚠ **2026-10-03(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    'Office のウィンドウで「読み込み直す」を押しても、開いていた文書がそのまま開き直るようになりました',
    /**
     * ⚠ **2026-10-03(682)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    'フォルダを選ぶと、中央に中のノートとフォルダの数と一覧が出るようになりました',
    /**
     * ⚠ **2026-10-03(682)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '本文の編集で、カーソルの行を上下の行と入れ替えられるようになりました',
    /**
     * ⚠ **2026-10-03(682)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '左のペインのタブが 1 つ減りました(「一覧」はフォルダに統合)',
    /**
     * ⚠ **2026-10-03(918)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '表をコピーしても、並べ替えの矢印が貼り付けに混ざらなくなりました',
    /**
     * ⚠ **2026-10-03(1017)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-02 の節に原本
     */
    '編集中、選んだ範囲の文字数と行数がバーの右端に出るようになりました',
    /**
     * ⚠ **2026-10-03(682)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '新しいノートを作ると、題名の欄にすぐ打てるようになりました',
    /**
     * ⚠ **2026-10-03(529)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '本文の @日付 の右に「あと3日」「5日前」が薄く出るようになりました',
    /**
     * ⚠ **2026-10-03(1017)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '右のペインに、チェック項目の進み具合が出るようになりました',
    /**
     * ⚠ **2026-10-03(530)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '1 画面編集で、行の欄を開いたまま「保存」「やめる」を押しても画面が崩れなくなりました',
    /**
     * ⚠ **2026-10-03(855)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '板に置いたノートの中身が、板の上でそのまま読めるようになりました',
    /**
     * ⚠ **2026-10-03(274)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '見分けやすさの直し 4 件(消えたリンク / 右のペインの添付 / 縁のショートカット / 全部出しています)',
    /**
     * ⚠ **2026-10-03(529)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    'SQL で、複数のファイルを並べて 1 つの SQL で調べられるようになりました',
    /**
     * ⚠ **2026-10-02(1017)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '選んでいるときだけ、書式のバーの説明が「選んだ範囲を囲みます」になります',
    /**
     * ⚠ **2026-10-02(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '「中まで全部出す」の行に、どのフォルダの中かが出ます',
    /**
     * ⚠ **2026-10-02(1228)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '今日入れた動線の手直し: 折りたたんだ縁の押された色 / 探す欄の > の間はタブが隠れる / Esc で欄へ戻る',
    /**
     * ⚠ **2026-10-02(1231)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '板の付箋に乗せて ● をドラッグし、別の付箋へ線を引くと、本文を打たずに線でつなげます',
    /**
     * ⚠ **2026-10-02(1017)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    'Office の「挿入 → 画像」に、ノートの添付の画像が並ぶようになりました',
    /**
     * ⚠ **2026-10-02(1231)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    'フォルダのタブに「中まで全部出す」が付き、下の階層まで平らに並べられます',
    /**
     * ⚠ **2026-10-02(1228)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '左のペインを折りたたんでも、画面下のボタンが細い縁に残ります',
    /**
     * ⚠ **2026-10-02(1231)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '「探す」の結果からノートを開くと、一致した語の所まで送って色を付けます',
    /**
     * ⚠ **2026-10-02(275)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '左の探す欄に > を打つと、操作を名前で探して実行できます',
    /**
     * ⚠ **2026-10-02(1230)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    'DuckDB で実行するときは表を作れるようになりました(ウィンドウを閉じると消えます)',
    /**
     * ⚠ **2026-10-02(1233)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '音・動画の切り出し: 1 秒未満の名前に小数が付き、始まりと終わりを決める前は説明文が先に出ます',
    /**
     * ⚠ **2026-10-02(999)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    'メッセージに「注意」が溜まるようになりました',
    /**
     * ⚠ **2026-10-02(1102)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '本文の card に重ねても、下見が出るようになりました',
    /**
     * ⚠ **2026-10-02(1220)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '読む画面に入っていた 18 件の改善をまとめて知らせます(2 つは設定でオフにできます / 読了目安をそろえました)',
    /**
     * ⚠ **2026-10-02(1264)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '右のペインのボタンが、絵の無い字だけになりました',
    /**
     * ⚠ **2026-10-02(1264)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '画面の字を 3 か所整えました(チェックリストの名前 / 1 列の表の知らせ / 保存が止まったときの入口)',
    /**
     * ⚠ **2026-10-02(996)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '「SQL で調べる」の画面を 4 か所整えました',
    /**
     * ⚠ **2026-10-02(1272)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    'リンク先のノートが無いリンクが、押す前に点線で分かります',
    /**
     * ⚠ **2026-10-02(1271)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '本文の @日付 を押すと、その日のノートが開きます',
    /**
     * ⚠ **2026-10-02(1218)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '左のペインの「本文ごと探す」欄に、最近探した語が候補で出ます',
    /**
     * ⚠ **2026-10-02(1266)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '右のペインに「添付」の行が付き、押すと本文のその場所へ飛びます',
    /**
     * ⚠ **2026-10-02(1264)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '「目次」のボタンが、本文を送っても右上に付いて来るようになりました',
    /**
     * ⚠ **2026-10-02(1003)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    'チェックリストを、右クリックでまとめて未完了 / 完了にできるようになりました',
    /**
     * ⚠ **2026-10-02(215)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '表の列幅を、原文のまま揃えられるようになりました',
    /**
     * ⚠ **2026-10-02(1240)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    'リストの字下げが、Tab と Ctrl + ] / Ctrl + [ でできるようになりました',
    /**
     * ⚠ **2026-10-02(529)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '目次を開くと、いま読んでいる章が分かるようになりました',
    /**
     * ⚠ **2026-10-02(1228)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    '字を選んで URL を貼ると、その字がリンクになるようになりました',
    /**
     * ⚠ **2026-10-02(1220)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-10-01 の節に原本
     */
    'リストの行末で Enter を押すと、次の行に同じ記号が続くようになりました',
    /**
     * ⚠ **2026-10-01(1207)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-27 の節に原本
     */
    '編集中でも、スタックに載せた別のノートを動かしたり書き足したりできるようになりました',
    /**
     * ⚠ **2026-10-01(918)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-27 の節に原本
     */
    '章のウィンドウの上に「読むだけ」と出るようになりました',
    /**
     * ⚠ **2026-10-01(950)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-27 の節に原本
     */
    '押しても何も起きなかった所で、理由が出るようになりました',
    /**
     * ⚠ **2026-10-01(813)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-27 の節に原本
     */
    '見出しの右クリックから、その章だけを別のウィンドウで読めるようになりました',
    /**
     * ⚠ **2026-10-01(#1206)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-26 の節に原本
     */
    'コードの枠に✎が出て、その枠だけをその場で編集できるようになりました',
    /**
     * ⚠ **2026-10-01(#530)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-26 の節に原本
     */
    '見出しの右クリックから、その章だけをその場で編集できるようになりました',
    /**
     * ⚠ **2026-10-01(#146)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-26 の節に原本
     */
    '「システム」の設定が、選択肢の少ない項目はボタンで選べるようになりました',
    /**
     * ⚠ **2026-10-01(#813)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-26 の節に原本
     */
    '一覧タブでも、Ctrl / Shift でノートを複数選べるようになりました',
    /**
     * ⚠ **2026-10-01(#582)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-25 の節に原本
     */
    '編集しているとき、画面のいちばん下にも「編集中」と出るようになりました',
    /**
     * ⚠ **2026-10-01(#1102)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-25 の節に原本
     */
    '一覧とフォルダの表で、行の右クリックに「ノートを編集する」が入りました',
    /**
     * ⚠ **2026-10-01(#274)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-25 の節に原本
     */
    '左上・左下・2 ペインの下のボタンを、絵だけの同じ大きさのボタンにしました',
    /**
     * ⚠ **2026-10-01(#918)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-25 の節に原本
     */
    'ボタンの絵を、色の付いた絵に替えました',
    /**
     * ⚠ **2026-10-01(#683)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-25 の節に原本
     */
    '一覧タブでもキーボードで行を選べて、ノートや別ウィンドウを閉じるショートカットが増えました',
    /**
     * ⚠ **2026-10-01(#1017)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-25 の節に原本
     */
    'ボタンの名前を、押すと何が起きるかが分かる形に変えました',
    /**
     * ⚠ **2026-10-01(#1189)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-25 の節に原本
     */
    '編集中でも、スタックに載せた別のノートのチェックや表を触れるようにしました',
    /**
     * ⚠ **2026-10-01(#1087)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-25 の節に原本
     */
    'その場所から編集に入るときも、別のタブで編集中かを確かめるようにしました',
    /**
     * ⚠ **2026-10-01(#1029)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-25 の節に原本
     */
    '2 ペインの右クリックと、押せないときの説明を直しました',
    /**
     * ⚠ **2026-10-01(#1038 #950 #1010)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-21 の節に原本
     */
    'ノートを閉じて、コレクションの画面へ戻れるようになりました',
    /**
     * ⚠ **2026-10-01(#967 #992)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-21 の節に原本
     */
    '右のペインのボタンが、役割ごとにまとまりました',
    /**
     * ⚠ **2026-10-01(#1174)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-21 の節に原本
     */
    'これまでのお知らせが、ヘルプから「システム」へ移りました',
    /**
     * ⚠ **2026-10-01(#1169)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-21 の節に原本
     */
    '「システム」の画面が 6 つの節に組み替わりました',
    /**
     * ⚠ **2026-10-01(#1172)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-21 の節に原本
     */
    '書き出したバックアップの名前で、中身が分かるようになりました',
    /**
     * ⚠ **2026-10-01(#1170)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-21 の節に原本
     */
    'ワーカーの動きが「処理の記録」に溜まるようになりました',
    /**
     * ⚠ **2026-10-01(#1178)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-21 の節に原本
     */
    'アプリからの知らせが「メッセージ」に溜まるようになりました',
    /**
     * ⚠ **2026-10-01(#1173)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-21 の節に原本
     */
    '何も選んでいないときの右のペインに、ノート全体の書き出しが出るようになりました',
    /**
     * ⚠ **2026-10-01(#1171)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-20 の節に原本
     */
    '左下の「設定」が「システム」になりました',
    /**
     * ⚠ **2026-10-01(#1166)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-20 の節に原本
     */
    '起動のたびに、中身が壊れていないかを自動で軽く調べるようになりました',
    /**
     * ⚠ **2026-10-01(#1168)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-18 の節に原本
     */
    '壊れていないか調べた結果から、そのまま直せるようになりました',
    /**
     * ⚠ **2026-10-01(#1165)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-18 の節に原本
     */
    '中身を残したまま、保存領域だけ作り直せるようになりました',
    /**
     * ⚠ **2026-10-01(#1167)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-17 の節に原本
     */
    '壊れたときの取り出しに、添付も入るようになりました',
    /**
     * ⚠ **2026-09-27(#1081、編集中の横に留めた別のノート)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-17 の節に原本
     */
    '壊れたときのボタンに、説明が出るようになりました',
    /**
     * ⚠ **2026-09-27(#1080、章のウィンドウの「読むだけ」)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-17 の節に原本
     */
    '中身を捨てて、まっさらにできるようになりました',
    /**
     * ⚠ **2026-09-27(#1051、黙って何も起きなかった 4 つ)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    '開けない大きさの「1 ファイルの HTML」ができなくなりました',
    /**
     * ⚠ **2026-09-27(#1044 段4、章の別ウィンドウ)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    '大きさの表示に GB が出るようになりました',
    /**
     * ⚠ **2026-09-26(#1044 段3、コード枠の ✎)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    'parquet と json を、SQL で調べられるようになりました',
    /**
     * ⚠ **2026-09-26(#1044 段2、章だけ編集)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    'DuckDB が読み込む部品が、35 メガから 41 メガになりました',
    /**
     * ⚠ **2026-09-26(#1038 台帳③ 段 J、C18 設定のボタンの列)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    '壊れてしまったときに、元へ戻せるようになりました',
    /**
     * ⚠ **2026-09-26(#1038 台帳③ 段 G、C13 一覧タブの複数選択)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    '並べ替えが、本文の大きさに関係なく軽くなりました',
    /**
     * ⚠ **2026-09-25(#1038 台帳③ 段 D / C4、編集中の状態を 1 語で)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    'ウィンドウを 2 つ開いていても、ノートの所属フォルダが消えなくなりました',
    /**
     * ⚠ **2026-09-25(#1038 台帳③ C1 行の右クリックに「編集」)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    'SQL で調べる のパネルが、広い表を書いた後でも重くならなくなりました',
    /**
     * ⚠ **2026-09-25(#1054 段② 3 つの帯を均一な正方形タイルへ)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    '4GB を超えるバックアップも、書き出して取り込み直せるようになりました',
    /**
     * ⚠ **2026-09-25(#1054 段① 図案の書体を Phosphor Duotone へ)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    '空き容量が足りなくなったら、ノートの保存を止めて先にお知らせします',
    /**
     * ⚠ **2026-09-25(#1042 一覧タブの矢印キー / ノートと面を Escape で閉じる)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    '保存領域の残りが見えるようになり、少なくなったら先に知らせます',
    /**
     * ⚠ **2026-09-25(#1046 ボタンの名前)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    '中身が壊れていないか調べて、読めるノートを取り出せるようになりました',
    /**
     * ⚠ **2026-09-25(#1043 編集中でも別のノートを止めない)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    '保存されている中身が壊れたとき、書き込みを止めて取り出し方を出します',
    /**
     * ⚠ **2026-09-25(編集に入る口を startEditAt 1 本へ)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    'ER 図に、本文の表も出るようになりました',
    /**
     * ⚠ **2026-09-25(#1045 修理の束)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    'ER 図で、キーどうしを自分でつなげるようになりました',
    /**
     * ⚠ **2026-09-21(#1032 ノートを閉じて、コレクションへ戻る)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    '右のペインを折りたたんでも、画面全体が横にずれなくなりました',
    /**
     * ⚠ **2026-09-21(#1017 段③-2 「これまでのお知らせ」の入口をシステムへ)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    'SQL のパネルで、選んだ対象が選び所に残るようになりました',
    /**
     * ⚠ **2026-09-21(#1017 段③-1 「システム」を型ごとの 6 節へ)に、いちばん
     *   古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    '選んだ字を、そのままコードや数式や図や表にできるようになりました',
    /**
     * ⚠ **2026-09-21(#1017 段④b バックアップの末尾で中身が分かる)に、いちばん
     *   古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-16 の節に原本
     */
    'ボタンのバーの余りが灰色に塗られるのを直しました',
    /**
     * ⚠ **2026-09-21(設計 doc §7、段②b ワーカーの動きを「処理の記録」へ)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-15 の節に原本
     */
    '録音を開いたとき、終わりまで進められるようになりました',
    /**
     * ⚠ **2026-09-21(#1017 段②a メッセージ)に、段④a と合わせて 2 件が枠から出た**。
     * 🔑 配布済み:CHANGELOG.md の 2026-09-15 の節に原本
     */
    '段組み表示のとき、拡大表示でも区切り線がぼやけなくなりました',
    /**
     * ⚠ **2026-09-21(#1017 段④a 何も選んでいないときの右の列に書き出しを出す)に、
     *   いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-15-about-oss" …` → a7c0efe
     */
    'ヘルプに、開発者・ソース・使っているオープンソースの一覧が出るようになりました',
    /**
     * ⚠ **2026-09-20(#1017 段⓪「設定」→「システム」の改名)に、いちばん古い 1 件が
     *   枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-15-sql-duckdb" …` → 0d458fe
     */
    '取り込んだ表を DuckDB でも調べられるようになりました',
    /**
     * ⚠ **2026-09-18(調べた結果からそのまま直せる)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-15-place-line-anchor" …` → 346a83c6
     */
    '線を付箋のどこにつなぐか、決められるようになりました',
    /**
     * ⚠ **2026-09-18(#1006 中身を残して作り直す)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-15-place-lines-pptx" …` → b9507274
     */
    '板の線が、PowerPoint にも出るようになりました',
    /**
     * ⚠ **2026-09-17（#1005 拾い出しに添付を入れる）に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-15-place-name-japanese" …` → cac8d012
     */
    '付箋や図の名前に、日本語が使えるようになりました',
    // ⚠ 2026-09-17(壊れたときのボタンに説明を出す)で枠から落ちた
    'SQL の画面で、表のつながりを図で見られるようになりました',
    // ⚠ 2026-09-17(#986 段③)で枠から落ちた
    'SQL を打つ欄に、行番号と色が付きました',
    /**
     * ⚠ **2026-09-16(#996 開けない 1 枚を作らせない)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-place-lines" …` → 543599a3
     */
    '板の付箋どうしを、線でつなげるようになりました',
    /**
     * ⚠ **2026-09-16(#978 大きさに GB の段)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-sql-rows-window" …` → 44d8553d
     */
    'SQL の答えが 500 行で切られなくなりました',
    /**
     * ⚠ **2026-09-16(#682 段④c parquet / json を調べる)に、いちばん古い 1 件が
     *   枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-sql-answer-to-file" …` → a53609b8
     */
    'SQL の答えを、そのままファイルに書き出せるようになりました',
    /**
     * ⚠ **2026-09-16(#682 段④b DuckDB の部品が 41 メガへ)に、いちばん古い 1 件が
     *   枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-sql-input-grow" …` → 7a92990c
     */
    'SQL を打つ欄が、打った行数に合わせて伸びるようになりました',
    /**
     * ⚠ **2026-09-16(#986 壊れても戻せる)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-sql-input-keys" …` → 86245d07
     */
    'SQL で調べる の欄で、前に打った字を ↑ で戻せるようになりました',
    /**
     * ⚠ **2026-09-16(#984 並べ替えの重さ)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-sql-schema-note" …` → 576c3d1b
     */
    'SQL で調べる のパネルから、DB の構造を 1 枚のノートに書き出せるようになりました',
    /**
     * ⚠ **2026-09-16(#973 居場所の番号)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-voice-boost" …` → 0307debf
     */
    '録った音を、聞くときだけ聞き取りやすく整えられるようになりました',
    /**
     * ⚠ **2026-09-16(#968 ── 広い csv の重さ)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-audio-trim" …` → 000a123b
     */
    '録音の前後を削って、その範囲だけを新しい録音にできるようになりました',
    /**
     * ⚠ **2026-09-16(#971 段④ ── 4GB を超える書庫)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-place-shape" …` → aacb256a
     */
    '付箋の形を、丸やひし形に変えられるようになりました',
    /**
     * ⚠ **2026-09-16(#971 段② ── 書き込む前に空きを見る)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-sql-stay" …` → ca54f469
     */
    'SQL で調べる を開いたまま、ノートを押してもパネルが残るようになりました',
    /**
     * ⚠ **2026-09-16(#971 段② ── 容量の見張り)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-xlsx-sql" …` で引ける
     */
    '取り込んだ Excel のファイル(.xlsx)を、SQL で調べられるようになりました',
    /**
     * ⚠ **2026-09-16(#971 段③ ── 調べる / 拾えるだけ取り出す)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-14-repeat-move" …` で引ける
     */
    '繰り返しの予定を、ドラッグして動かせるようになりました',
    /**
     * ⚠ **2026-09-16(#971 ── 壊れたときに書き込みを止める)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-icon-list-fold" …` → ee1d27d
     */
    'アプリの目印を選ぶ絵の一覧が、折りたためるようになりました',
    /**
     * ⚠ **2026-09-16(#918 段⑤d-2/d-3 ── 本文の表と 0 本の理由)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-search-field-name" …` → e9defc9
     */
    '左の「探す」の欄が「本文ごと探す」になりました',
    /**
     * ⚠ **2026-09-16(#918 段⑤d-1 ── 自分で繋ぐ)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-schedule-touch-drag" …` → e9defc9
     */
    '予定のカードを、指でもドラッグして動かせるようになりました',
    /**
     * ⚠ **2026-09-16(#961 ── 横スクロール)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-sql-open-local-file" …` → d757603
     */
    '手持ちのファイルも、SQL で調べられるようになりました',
    /**
     * ⚠ **2026-09-16(#682 段③c ── エンジンの選び所)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-sql-csv-attachment" …` → 71c808d
     */
    '取り込んだ .csv / .tsv も、SQL で調べられるようになりました',
    /**
     * ⚠ **2026-09-16(#959 ── SQL の選び所)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-tile-open-target-once" …` → 71c808d
     */
    'アプリのタイルを右クリックすると、その場だけ開き方を選べるようになりました',
    /**
     * ⚠ **2026-09-16(#950 ── 選んだ字を囲む)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-pinned-app-settings" …` → 5f10ef4
     */
    'スタックの枠でも、添付の設定を触れるようになりました',
    /**
     * ⚠ **2026-09-16(#951 ── 帯の灰色)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-app-open-target" …` → 0d9cc03
     */
    'アプリを別のウィンドウで開けるようになりました(設定で選べます)',
    /**
     * ⚠ **2026-09-15(#952 A3 ── 録音の終わり時刻)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-body-icons" …` → ddecd62
     */
    '本文の中にも図案(アイコン)を置けるようになりました',
    /**
     * ⚠ **2026-09-15(#953 / #551 C ── 段組みの罫線)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-link-favicon" …` → 2ac66ea
     */
    'リンクのアプリに、リンク先のアイコンを取り込めるようになりました',
    /**
     * ⚠ **2026-09-15(#682 段② ── DuckDB)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-app-group-order" …` → 29103d8
     */
    'アプリのグループそのものを、並べ替えられるようになりました',
    /**
     * ⚠ **2026-09-15(#530 段③c ── 線の通り方)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-app-group-icon" …` → 1295a5d
     */
    'アプリのグループの見出しに、目印を置けるようになりました',
    /**
     * ⚠ **2026-09-15(#530 段③b ── 線の付く場所)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-import-smart" …` → f3e3d5b
     */
    '書き出したスマートフォルダを取り込み直しても、スマートフォルダのままになりました',
    /**
     * ⚠ **2026-09-15(#530 段③e ── 線を PowerPoint へ)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-app-group-fold-all" …` → f9b8965
     */
    'アプリのグループを、まとめて折りたためるようになりました',
    /**
     * ⚠ **2026-09-15(#530 ── 名前に日本語)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-app-group-fold" …` → 2 件
     */
    'アプリのグループを、折りたたんでしまえるようになりました',
    /**
     * ⚠ **2026-09-15(#918 段⑤ ── 表のつながり図)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-note-date-no-time" …` → 14191cc
     */
    'ノートに日付を付ける画面から、使われない「時刻」の欄をなくしました',
    /**
     * ⚠ **2026-09-14(#918 段②c/②d ── 行番号と色分け)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-task-repeat-menu" …` → 61ff45e
     */
    '予定のカードから、繰り返しを付けられるようになりました',
    /**
     * ⚠ **2026-09-14(#530 段③a ── 付箋どうしを線で繋ぐ)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-13-tile-reorder-mode" …` → 61ff45e
     */
    '指だけの端末でも、アプリのタイルを並べ替えられるようになりました',
    /**
     * ⚠ **2026-09-14(#918 段③ ── 件数上限を外す)に、いちばん古い 1 件が枠から出た**。
     * 🔑 原本は `CHANGELOG.md` の 2026-09-13 の節に在る。
     */
    'アプリのタイルは、2 回押すと開くようになりました',
    /**
     * ⚠ **2026-09-14(#918 段④ ── 答えを file へ)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-12-tile-reorder" …` → 60be7c9
     */
    'アプリのタイルを、自分で並べ替えられるようになりました',
    /**
     * ⚠ **2026-09-14(#918 段②b ── 打つ欄が伸びる)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-12-repeat-fixes" …` → 115c6be
     */
    '繰り返しの予定が、正しく出て・正しく鳴るようになりました',
    /**
     * ⚠ **2026-09-14(#918 段②a ── 打つ欄の ↑ ↓ と字下げ)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-12-scrollbar-thin" …` → f521e19
     */
    'スクロールバーが細くなり、ドラッグしやすくなりました',
    /**
     * ⚠ **2026-09-14(#918 段① ── 構造をノートへ)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-12-builtin-tile-icons" …` → 793152d
     */
    '組み込みアプリのタイルにも目印が付きました',
    /**
     * ⚠ **2026-09-14(#772 段① B ── 音を聞きやすくする)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-12-app-tile-icons" …` → bebb24b
     */
    'アプリのタイルの目印を、絵から選べるようになりました',
    /**
     * ⚠ **2026-09-14(#683 段②a ── 録音の切り出し)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-11-material-icons" …` → 76a01ab
     */
    'ボタンやタブの絵が、マテリアルデザインの絵になりました',
    /**
     * ⚠ **2026-09-14(#530 案 A ── 付箋の形)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-11-recent-sort" …` → e80ba89
     */
    '一覧を「最近開いた順」で並べられるようになりました',
    /**
     * ⚠ **2026-09-14(#906 ── SQL の面を残す)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-11-help-toc-all" …` → e80ba89
     */
    'ヘルプの目次に、細かい見出しまで全部出るようになりました',
    /**
     * ⚠ **2026-09-14(#854 段③ ── xlsx を SQL で調べる)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-move-picker" …` → 99e4465
     */
    'フォルダの移動先の選ぶ欄をやめ、「移す…」に一本化しました',
    /**
     * ⚠ **2026-09-14(#855 決4 ── 繰り返しを掴んで動かす)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-drop-and-notice" …` → 99e4465
     */
    '横に並べて使うときの、ドロップ先と知らせを揃えました',
    /**
     * ⚠ **2026-09-13(#770 ④ ── 絵の一覧を畳む)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-captures" …` → 99e4465
     */
    '音/動画: 録ったものが、1 つのパネルに並ぶようになりました',
    'SQL で調べる が、打ちやすく・読みやすくなりました',
    /**
     * ⚠ **2026-09-13(#855 決1 ── 予定の札を指で動かす)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-saving-line" …` → 9d118e3
     */
    '保存に時間がかかっているとき、画面の下に「保存中…」と出るようになりました',
    /**
     * ⚠ **2026-09-13(#854 段① ── 添付の csv)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-phone-links" …` → 0d29fee
     */
    '本文に書いた電話番号を、押すとかけられるようにできます(設定から)',
    /**
     * ⚠ **2026-09-13(#884 段② ── その場だけの開き方)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-sql-guest" …` → b1979e5
     */
    '取り込んだ .sqlite を、SQL で調べられるようになりました',
    /**
     * ⚠ **2026-09-13(#884 段② ── その場だけの開き方)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-sql-polish" …` → 0d29fee
     */
    'SQL で調べる の、押しても何も起きない所と、案内が合わない所を直しました',
    /**
     * ⚠ **2026-09-13(#884 段① ── アプリの開き方)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-sql-to-note" …` → 51d2a59
     */
    'SQL の答えを、そのままノートに書き出せるようになりました',
    /**
     * ⚠ **2026-09-13(#853 段① ── 本文の図案)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-sql-csv" …` → 8368eb9
     */
    '本文に書いた csv の表を、SQL で調べられるようになりました',
    /**
     * ⚠ **2026-09-13(#856 段② ── リンク先の印)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-storage-where" …` → f557f5f
     */
    '保存先が「いまどこか」を、ヘルプで確かめられるようになりました',
    /**
     * ⚠ **2026-09-13(#857 段② ── 目印の表)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-sql-pane" …` → da1670f
     */
    'SQL で自分のノートを調べられるようになりました',
    /**
     * ⚠ **2026-09-13(#857 段③ ── 群そのものの並べ替え)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-archive-window" …` → 4e2f94f
     */
    'zip の中の一覧が、別のウィンドウで開くようになりました',
    /**
     * ⚠ **2026-09-13(#857 段② ── 見出しの目印)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-selfhost-update" …` → 09cc6e7
     */
    '自分のパソコンで動かす一式に、「どこから作ったか」が書かれるようになりました',
    /**
     * ⚠ **2026-09-13(#870 ── スマートフォルダの取り込み)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-copy-history" …` → 4ea9636
     */
    '前にコピーした物を、取り出せるようになりました',
    /**
     * ⚠ **2026-09-13(#857 段④の仕上げ ── すべて畳む)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-zip-peek" …` → b665c99
     */
    'zip の中を見て、選んだ物だけ取り出せるようになりました',
    /**
     * ⚠ **2026-09-13(#857 段④ ── グループを畳む)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-scrap-paste" …` → feee82a
     */
    'コピーした物を、選んでまとめて貼れるようになりました',
    /**
     * ⚠ **2026-09-13(#865 ── 日付の小窓の時刻欄)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-selfhost-bundle" …` → 096944d
     */
    'PKC を自分のパソコンで動かす一式を、ここからダウンロードできるようになりました',
    /**
     * ⚠ **2026-09-13(#855 段 0 の 3 つ目 ── 札の繰り返し)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-manual-toc-fold" …` → 7ef7bb5
     */
    'スマホでマニュアルを開くと、目次が折りたたまれて出るようになりました',
    /**
     * ⚠ **2026-09-13(#857 段①b-2 ── 並べ替えモード)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-storage-fallback-line" …` → 7ef7bb5
     */
    '保存先が使えないときに、何が起きているかを画面が言うようになりました',
    /**
     * ⚠ **2026-09-13(#857 段①b ── ダブルタップ)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-file-drop-pinned" …` → e793190
     */
    'スタックの枠へドロップしたファイルが、その枠のノートに入るようになりました',
    /**
     * ⚠ **2026-09-12(#857 段① ── タイルの並べ替え)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-block-handoff" …` → f9a3d79
     */
    '本文のブロックを、ドラッグして別のノートへ持っていけるようになりました',
    /**
     * ⚠ **2026-09-12(#855 段 0 ── 繰り返しの直し)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-file-drop-place" …` → 88d1a1f
     */
    'パソコンの中のファイルを、本文のドロップした所へ入れられるようになりました',
    /**
     * ⚠ **2026-09-12(#858 ── スクロールバー)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-cell-tap-hint" …` → 9295f06
     */
    'スマホ・タブレットで、表のセルが押せることが字で出るようになりました',
    /**
     * ⚠ **2026-09-12(#281 ── 組み込みタイルの目印)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-prose-align-and-keys" …` → bc738d2
     */
    '本文を「中央」か「左」から選べるようになりました',
    /**
     * ⚠ **2026-09-12(#770 段② ── タイルの目印)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-capture-split-12h" …` → b77cb10
     */
    '録音・画面収録が途中で止まらなくなり、最大 12 時間まで録れます',
    /**
     * ⚠ **2026-09-11(マテリアルの図案)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-blocked-why-and-calc-palette" …` → 980000c
     */
    'スマホでも「作る」が押せない理由が出るようになり、その場で計算を「操作を探す」から呼べます',
    /**
     * ⚠ **2026-09-11(最近開いた順)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-notice-keep-and-table" …` → 7c3f801
     */
    'お知らせが 30 件まで読めるようになり、表は作った直後からセルに打てます',
    /**
     * ⚠ **2026-09-11(ヘルプの目次)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-split-and-office-size" …` → 6ddae0f
     */
    'スタックの枠が古いまま残るのを直し、Office の大きさの字を実際の量に直し、アプリの一覧に「組み込みアプリ」の見出しを付けました',
    /**
     * ⚠ **2026-09-09(#813)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-manual-jump" …` → bcc0b0a
     */
    'マニュアルの中の「→「設定」」のような字が、押せるようになりました',
    /**
     * ⚠ **2026-09-09(#809 の 4 件)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-manual-terms" …` → 8e8684b
     */
    'マニュアルに用語集が付き、「設定」と「ランチャー」が章になりました',
    /**
     * ⚠ **2026-09-09(#683 段①)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-manual-otherwise-split" …` → c8bda7e
     */
    'マニュアルの「書く」にあった「そのほか」が、7 つの名前の付いた節に分かれました',
    /**
     * ⚠ **2026-09-09(#837 K1/K2/K3)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-dev-build-stamp" …` → 90d02df
     */
    '開発版のバージョンの字に、そのビルドを作った日時が出るようになりました',
    /**
     * ⚠ **2026-09-09(「保存中…」)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-blocked-reason-everywhere" …` → 7854217
     */
    '編集中に押せないボタンが、どこから押しても同じ理由を言うようになりました',
    /**
     * ⚠ **2026-09-09(起動直後の止まりの直し)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-manual-start" …` → 7d10777
     */
    'マニュアルの先頭に「まず、ひととおり使ってみる」が付きました',
    /**
     * ⚠ **2026-09-09(#278 段②)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-manual-chapters" …` → 91b1d00
     */
    'ヘルプのマニュアルが 16 章に分かれ、目次から選べるようになりました',
    /**
     * ⚠ **2026-09-09(#681 の着地前レビューの直し)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-note-button-blocked" …` → 91b1d00
     */
    '編集中に「+ ノート」を押しても何も起きなかったのが、理由が出るようになりました',
    /**
     * ⚠ **2026-09-09(#681 段③ の 2 つ目)にいちばん古い 1 件が枠から出た** ──
     *   user 裁定 2026-09-06「古い順に出す」。
     * 🔑 配布済みであることの観測点は **main の log** である(本番の tag ではない ──
     *   user が読んでいるのは `/dev/` = main HEAD):
     *   `git log --oneline origin/main -S"2026-09-08-table-convert-quote" -- src/features/notice/notice-log.ts`
     */
    '引用(>)や ::: の中の表も、Markdown の表と CSV の表を行き来できるようになりました',
    /**
     * ⚠ **2026-09-08(#757 / #702)にいちばん古い 1 件が枠から出た** ── user 裁定
     *   2026-09-06「古い順に出す」。原本は CHANGELOG(650d9ce で配布済み)。
     */
    '表の空いているセルにも、押して打てるようになりました',
    /**
     * ⚠ **2026-09-08(#779 段⑧)にいちばん古い 1 件が枠から出た** ── user 裁定
     *   2026-09-06「古い順に出す」。原本は CHANGELOG(fef58d6 で配布済み)。
     */
    '追記すると足した所へ画面が動き、別のウィンドウは動かなくなりました',
    /**
     * ⚠ **2026-09-08(#779 段⑥ / #793)にいちばん古い 1 件が枠から出た** ── user 裁定
     *   2026-09-06「古い順に出す」。原本は CHANGELOG に在る(fc72eb1 で配布済み)。
     */
    '本文でそのまま計算できるようになりました(= を打って Enter)',
    /**
     * ⚠ **2026-09-08(#779 段④)にいちばん古い 1 件が枠から出た** ── user 裁定
     *   2026-09-06「古い順に出す」。原本は CHANGELOG に在る。
     * 🔑 落とす相手は **もう配ったもの**から選んだ:
     *   `git log --oneline origin/main -S"2026-09-06-touch-cell-mark" -- src/features/notice/notice-log.ts`
     *   → fc72eb1。
     */
    '指で触る端末で、表のどのセルが打てるか見えるようになりました',
    // ⚠ 2026-09-08(#789): 枠 10 を超えたので、いちばん古い 1 件を落とした
    //    (user 裁定 2026-09-06「古い順に出す」)。原本は CHANGELOG に在る
    '数式が書けるようになりました($ で囲みます)',
    // ⚠ 2026-09-08(#791): 枠 10 を超えたので、いちばん古い 1 件を落とした
    //    (user 裁定 2026-09-06「古い順に出す」)。原本はこの下の CHANGELOG に在る。
    //    🔑 落とす相手は origin/main に在るものから選んだ(6dc610b、2026-09-06 21:51)
    'ヘルプが開きやすくなり、選んでいるタブが見分けやすくなりました',
    /**
     * ⚠ **2026-09-08(#779 段③)にいちばん古い 1 件が枠から出た** ── user 裁定
     *   2026-09-06「古い順に出す」。原本は CHANGELOG に在る。
     * 🔑 落とす相手は **もう配ったもの**から選んだ:
     *   `git log --oneline origin/main -S"2026-09-06-primary-action" -- src/features/notice/notice-log.ts`
     *   → f5c6b7c(2026-09-06 19:51)。⚠ `origin/` を落とすと空が返り、
     *   **「未配布」に見える**(その誤りがこの波の主題である)。
     */
    'その画面で「次に押す物」が 1 つだけ濃くなりました',
    /**
     * 🔴 **2026-09-08 に 3 件落とした ── 「未配布」の観測点が間違っていたのを直した波**
     *   (user 報告「マニュアル分割が dev 版に反映されてないが? ヘルプのお知らせにも
     *   載ってない」)。
     *
     * ⚠ この file の上の注記は「未配布かどうか」を何度も
     *   `git show v3.2.0:src/features/notice/notice-log.ts` で見ている ── 🔴 **それは
     *   本番の tag にしか答えない**。user が読んでいるのは `/dev/`(main HEAD)なので、
     *   **main へ入った時点で配布済み**である。
     *   🔑 正しい観測点:`git log --oneline origin/main -S"<id>" -- src/features/notice/notice-log.ts`
     * ⚠ その誤りのせいで、2026-09-07〜08 に**既に配ってある 3 件**へ新しい話を足していた
     *   (`-help-manual-first` は 6dc610b / `-primary-action` は f5c6b7c /
     *   `-table-convert-touch` は 727cd3d で、どれも 2026-09-06 に main へ入っている)。
     *   🔴 `unreadNotices` は **id だけ**で既読を見るので、足した行は**帯に出ない**。
     * 🔑 直しは 3 件を**新しい id**(`2026-09-08-*`)へ移すこと ── その枠を作るため、
     *   いちばん古い 3 件を落とした(user 裁定 2026-09-06「古い順に出す」)。原本は CHANGELOG。
     */
    '表の右上の「▾」から、書き出しも形の書き換えもできるようになりました(指で触る端末でも)',
    '本文が画面の中央に置かれるようになりました(ページ設定の上限が掛かっているとき)',
    '表のセルを押して、キーだけで続けて打てるようになりました(｜ の表も csv の表も)',
    /**
     * 🔴 **枠が足りないときは、まず「同じ話をしている 2 件」を束ねる**
     * (着地前レビュー・実装 R2、2026-09-06)。
     *
     * ⚠ ここには 2026-09-06 に「高さの足りない画面…追記欄を畳んだ」を落とし、
     *   理由に「**この 1 件は v3.2.0 に入っている**」と書いていた ── **事実と逆**である。
     *   🔑 観測点:`git show v3.2.0:src/features/notice/notice-log.ts | grep '^    id: '`
     *   が返す id は**全部 2026-08-28 / 08-29** ── 09-05 の entry は 1 件も無い。
     *   ⚠ つまり**一度も誰の画面にも出ていない**お知らせを「配った」と書いて捨てていた。
     *   ⚠ しかも**すぐ下の注記が同じ 1 件を名指しで戒めている**(前回は踏みかけて避けた)。
     * 🔑 直し方は「落とす相手を選び直す」ではなく**束ねる** ──
     *   `2026-09-05-table-format-convert`(右クリック)と
     *   `2026-09-06-table-convert-touch`(▾)は**同じ小窓の同じ操作**なので 1 件にした。
     *   その枠で、指の端末向けの 1 件を登記表へ戻してある。
     * ⚠ 残る 10 件は**全部 09-05 / 09-06 = 全部未配布**なので、
     *   「配ったものから押し出す」規則はこの波では使えない ── 束ねるのが唯一の道である。
     */
    // ⚠ 上限 10 を超えたので 2026-09-06 に落とした(原本は CHANGELOG。#708 裁定②)
    // ⚠ **未配布どうしを束ねた残り** ── 中身は上の 1 件に入っている(消えていない)
    '表を右クリックして、Markdown の表 ⇄ csv の表に作り変えられるようになりました',
    /**
     * 🔴 **2026-09-06(#707、数式)に、いちばん古い 1 件を落とした。**
     *
     * ⚠ **今回は「束ねる」が使えない** ── 上の注記は「残る 10 件は全部未配布なので
     *   束ねるのが唯一の道」と書いているが、**その前提はもう崩れている**:
     *   09-05 / 09-06 の entry は**今日 main へ入った = `/dev/` に配ってある**。
     *   🔑 観測点:`git log --oneline origin/main` に 2026-09-06 の merge が並ぶ。
     * ⚠ 配ったあとに 2 件を束ねると、**片方を既に読んだ人にはもう片方が届かない**
     *   (`unreadNotices` は id だけで判定する ── #720 で 1 度踏んだ形)。
     * 🔑 だから user 指示 2026-08-07 の「最大 10 件」の本来の形に戻す ──
     *   **いちばん古い 1 件が枠から出る**。⚠ 失うものはある(まだ読んでいない人には
     *   この 1 件のカードが出ない)が、束ねるより**影響を受ける人が少ない**。
     *   原本は CHANGELOG に在る。
     */
    '何も無い一覧から作れるようになり、指で触る端末では押せないキーの名前が消えました',
    /**
     * ⚠ **2026-09-06(#750 I2)にも、いちばん古い 1 件が枠から出た**(user 裁定
     *   2026-09-06「古い順に出す」)── 原本は CHANGELOG に在る。
     * 🔑 この波は 09-05 / 09-06 が**全部 `/dev/` に配ってある**ので、束ねると
     *   片方を既に読んだ人にもう片方が届かない(#720 で踏んだ形)。
     */
    '読み上げとキーボードで使いやすくなり、OS がダークの端末で最初に白い画面が出なくなりました',
    /**
     * ⚠ **2 度目の「束ねて枠を空ける」**(2026-09-06、#722 P2-11)。
     * 🔑 本文の中央寄せのお知らせを足す枠が要ったが、登記表の 10 件は**全部未配布**
     *   なので「もう配ったもの」から押し出せない ── 上と同じく**同じ主題の 2 件**
     *   (`｜ の表も押して打てる` と `セルを鍵だけで続けて打てる`)を 1 件へ束ねた。
     * ⚠ **落としたのではない** ── 中身は `2026-09-06-table-cell-fixes` に入っている。
     */
    '｜ で書いた表も、セルを押してその場で打てるようになりました',
    /**
     * ⚠ **3 度目の「束ねて枠を空ける」**(2026-09-06、#722 P2-10)。
     * 🔑 「主の操作を 1 つだけ濃く」のお知らせを足す枠が要った ── 登記表の 10 件は
     *   **まだ全部未配布**なので、押し出す相手を「もう配ったもの」から選べない。
     *   ⚠ 落とすと**誰の画面にも一度も出ないまま消える**ので、同じ主題の 2 件
     *   (どちらも**表の右上の「▾」の小窓**の話)を 1 件へ束ねた。
     * ⚠ **落としたのではない** ── 持ち出しの 4 行は
     *   `2026-09-06-table-convert-touch` に畳んである(⧉ の手数の話も含めて残した)。
     * 🔑 観測点:`git show v3.2.0:src/features/notice/notice-log.ts | grep '^    id: '`
     *   が返す id は**全部 2026-08-28 / 08-29**(09-05 / 09-06 は 1 件も無い)。
     */
    '表を Markdown・HTML・CSV でも書き出せるようになりました(.csv で保存もできます)',
    /**
     * ⚠ **4 度目の「束ねて枠を空ける」**(2026-09-06、#719)。
     * 🔑 「ヘルプの並び」のお知らせを足す枠が要ったが、登記表の 10 件は**まだ全部未配布**
     *   ── 押し出す相手を「もう配ったもの」から選べない。**同じ主題の 2 件**
     *   (どちらも「**保存の直後に古い内容が使われる**」話)を 1 件へ束ねた。
     * ⚠ **落としたのではない** ── 書き戻しの 3 行は
     *   `2026-09-05-scan-after-save`(題名も広げた)に全部入っている。
     */
    '「元のファイルへ書き戻す」が、保存した直後でも最新の内容で書き戻すようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-06 に落とした(原本は CHANGELOG。#747 の 1 件を足した分)
    // ⚠ **押し出す相手は「もう配ったもの」から選ぶ** ── 2026-09-06 に 1 度、
    //    まだ 1 度も配っていないお知らせ(追記欄の畳み)を落としかけた
    //    (v3.2.0 の登記表に 09-05 は 0 件 = 誰の画面にも出ないまま消えるところだった)
    '指で触る端末で、押す所が 24 ピクセルより小さくならないようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG。#708 段④ の 1 件を足した分)
    'スマホで表の数字が折れず、csv の表・本文の題名・ボタンのバー・説明欄・右のペインのタグの見え方を直しました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG。#708 段③ の 1 件を足した分)
    'スタックをキーと「操作を名前で探す」から操作でき、いまの並びをノートとして保存して載せ直せるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    '左の一覧の行を右クリックして名前を変える・移す・中に作るができ、章への参照もコピーできるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    '「探す」が組み込みアプリになり、本文の抜粋つきで関連の高い順に見つけられるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    '本文のブロックをドラッグして並べ替えられるようになりました(編集に入らずに)',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    '編集中に押せないボタンが薄く見え、保存・キャンセルの字と書式ボタンの説明が揃いました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'ノートの作成日・更新日が、お使いの端末の日付で出るようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG。#720 の 1 件を足した分)
    '操作の呼び方を、全部「コピー」に揃えました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'ノートを別のウィンドウで開くと、追記欄つきで開き、書いている最中でも開けるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'スマホの「2 ペインで整理」で、行き先と所属フォルダが読め、長押しでチェックを足せるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    '予定表と連絡先が、組み込みアプリの別ウィンドウで開けるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    '添付を取り込んだとき、どこに増えたかが分かり、編集中でも保留するようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    '本文の右クリックから、章や囲みや板をまるごとコピーしたり、板を置いたり消したりできるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'マニュアルのウィンドウが、本体と同じ字で、1 ファイルの HTML からも同じように開けるようになりました',
    'Office で書いたマクロが、ウィンドウを閉じても残るようになりました',
    '書式バーの「図」を押すと、5 種類の図から選べるようになりました',
    '「ここに追記する」で開いた追記欄は、送ると元どおり折りたたまれるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'ノートを別のウィンドウで開けるようになりました(付箋のように何枚でも)',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'アドレス欄が、いま開いているノートを指すようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'スマホの「2 ペインで整理」が、1 枚ずつ大きく出るようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'スマホで使うときの説明を、マニュアルに足しました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'スマホを縦に持って整理するとき、どのフォルダにいるかが読めるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    '指で触る端末で、マウスを乗せないと出なかったものが出るようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    '「添付」で取り込んだファイルが、読んでいたノートの本文に入るようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'スマホで一覧へ戻っても、読んでいたノートが開いたままになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'スマホの幅では、一覧・本文・情報を 1 枚ずつ出すようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-05 に落とした(原本は CHANGELOG)
    'スタックに載せたノートが「スタック」になり、本文の上のバーから降ろせるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-04 に落とした(原本は CHANGELOG)
    'タグを打つ 3 つの欄が、どれも同じ作法になりました',
    // ⚠ 上限 10 を超えたので 2026-09-04 に落とした(原本は CHANGELOG)
    'タグが付かなかったとき、理由とタグの名前が出るようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-04 に落とした(原本は CHANGELOG)
    'マニュアルのウィンドウを入れ替えた回も、ウィンドウが前に出るようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-03 に落とした(原本は CHANGELOG)
    'タグの行を 2 行書いたときに、消えたことが分かるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-03 に落とした(原本は CHANGELOG)
    '右クリックのメニューの下に、指している項目の説明が出るようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-03 に落とした(原本は CHANGELOG)
    '追記欄を折りたたんでいても、「ここに追記する」でそのまま打てるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    'スタックに載せたノートが、開き直しても留まったままになりました',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    'マニュアルのウィンドウが、再読み込みしても消えなくなりました',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    'マニュアルを、マニュアルだけのウィンドウで読めるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    'マニュアルの抜けを直しました',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    'ヘルプでマニュアルの中を探せるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    'コードの囲みの呼び名を「コードブロック」にそろえました',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    'タグを 2 つ以上まとめて打てるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    'Office の設定を初期状態に戻せるようになりました',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    'ヘルプと設定の日本語を、ふだんの言い方に直しました',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    '2 ペイン編集でも、押した見出しのところから開きます',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    '見出しを右クリックすると、その章にできることが出ます',
    // ⚠ 上限 10 を超えたので 2026-09-02 に落とした(原本は CHANGELOG)
    '板の付箋が、PowerPoint でも置いたとおりの場所に出ます',
    // ⚠ 上限 10 を超えたので 2026-08-31 に落とした(原本は CHANGELOG)
    '画面が狭いときの横ずれと、一覧を折りたたんだときの Ctrl+F を直しました',
    // ⚠ 上限 10 を超えたので 2026-08-31 に落とした(原本は CHANGELOG)
    '押しても何も起きなかった所と、画面が狭いときに消えていた所を直しました',
    // ⚠ 上限 10 を超えたので 2026-08-31 に落とした(原本は CHANGELOG)
    'Office 表示の一式が LibreOffice 26.8 になりました',
    // ⚠ 上限 10 を超えたので 2026-08-31 に落とした(原本は CHANGELOG)
    '読んでいるノートをスタックに載せて、2 つ並べて読めるようになりました',
    // ⚠ 上限 10 を超えたので 2026-08-31 に落とした(原本は CHANGELOG)
    '本文を右クリックすると、段組みを切り替えられるようになりました',
    // ⚠ 上限 10 を超えたので 2026-08-31 に落とした(原本は CHANGELOG)
    '消したノートが、予定・連絡先・テンプレートの一覧から消えるようになりました',
    // ⚠ 上限 10 を超えたので 2026-08-30 に落とした(原本は CHANGELOG)
    '連絡先や Markdown を、PKC3 の画面にドロップして取り込めるようになりました',
    // ⚠ 上限を 10 へ揃えたので 2026-08-29 に落とした(原本は CHANGELOG)
    'Word / PowerPoint / PDF が、右クリックからも出せるようになりました',
    // ⚠ 上限を 10 へ揃えたので 2026-08-29 に落とした(原本は CHANGELOG)
    'タグの取りこぼしと呼び名をそろえました',
    // ⚠ 上限を 10 へ揃えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '本文に書いたタグが、右の情報ペインにも出るようになりました',
    // ⚠ 上限を 10 へ揃えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '本文のタグの集め方をそろえました(画面に出るものだけを集めます)',
    // ⚠ 上限を 10 へ揃えたので 2026-08-29 に落とした(原本は CHANGELOG)
    'タグの集計に、本文の中に書いたタグも入るようになりました',
    // ⚠ 上限を 10 へ揃えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '絞り込みで連絡先が 0 件でも、その場で戻れるようになりました',
    // ⚠ 上限を 10 へ揃えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '本文の中に書いたタグが、バッジで出るようになりました',
    // ⚠ 上限を 10 へ揃えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '段組みが幅で折りたたまれたとき、理由が画面に出るようになりました',
    // ⚠ 上限を 10 へ揃えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '本文の中にタグを書けるようになりました(編集中でも打てます)',
    // ⚠ 上限を 10 へ揃えたので 2026-08-29 に落とした(原本は CHANGELOG)
    'ヘルプを閉じてしばらくすると、マニュアルの分のメモリを返します',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '本文の画像も別のウィンドウで大きく見られ、ドラッグして送れます',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '図を押すと、別のウィンドウで実寸で開けます',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '段組みのまま、その場で書き替えられます',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    'UML の図が選ぶだけで入り、SVG も貼れば絵になります',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    'HTML の中で外から取得できなかったとき、理由が出ます',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '段と段のあいだの線を、はっきりさせられます',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    'Alt+C で段組みを切り替えられ、いま何段かが出ます',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '段組みで、縦に長い図や写真が切れなくなりました',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '行の編集で、下(上)まで来てもう 1 回押すと隣の行へ移ります',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    'クラス図・シーケンス図・状態遷移図・ER 図が描けます',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '連絡先の取り込みが、失ったものをきちんと言うようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '断り方と、目次の飛び方が良くなりました',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '連絡先を vCard で出し入れできるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '付箋を自由に置ける「板」が作れるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '見出しから目次が自動で出るようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    'タグを、その場で打てるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    'ペインと追記欄の大きさを、自分で決められるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    '予定のパネルで、外すのと足すのが分かるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-29 に落とした(原本は CHANGELOG)
    'ノート 1 件を、相手が開けるだけの HTML で渡せるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '段組みが、文字の大きさに合わせて広がるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '大きなウェブページも、そのまま貼れるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    'ウルトラワイドで、本文を段組みにして読めるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '文字の大きさを、自分で変えられるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '読んでいる本文から編集に入る押し方が変わりました(Ctrl+クリック)',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    'ノートが、どのスマートフォルダに集まっているか分かるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '生成 AI の返答を、見た目のまま貼れるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '左のペインの下のバーが 3 段から 2 段になり、一覧が広がりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '見出しが、本文と見分けやすくなりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '「操作を探す」の説明が、切れずに読めるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '種類のバッジが、押したパネルですぐ応えるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    'ノートの行を右クリックすると、できることが出るようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '連絡先のタブができました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '作業時間を計って、ノートに残せるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    'スマートフォルダに期日と状態が書けるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '録音が、本文に入らないことがあったのを直しました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '左のペインのタブの字が、隣に重ならなくなりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '本文の音・動画が、その場で聞けるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '録音と画面収録ができるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '表のセルに式が書けるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '表のセルを押して、そのまま打てるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '書き出したファイルにも、囲みの中身が入るようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-28 に落とした(原本は CHANGELOG)
    '囲みの中身を、添付から取れるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    '手元の Word / Excel / PowerPoint を、そのまま開いて直せるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    'サイドバーで、種類を選んで絞れるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    '書きながら、別のノートへのリンクを選んで入れられるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    '大きな写真を添付すると「縮めますか」と聞くようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    'ノートの並びを、AI に相談できる形でコピーできるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    'ハイライト・ルビ・圏点・打ち消しを、キーで入れられるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    '操作を名前で探せるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    'ノートから別のノートへ、リンクを張れるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    'スマートフォルダが、タグ以外でも絞れるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    '表や箇条書きの 1 行を直すとき、まわりが消えなくなりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    'スマートフォルダ: 条件に合うノートが自動で集まります',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    '2 ペインで整理するとき、場所を扱う道具が増えました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    'リッチテキストで貼っても、書式もコードも残るようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    'PKC3 ごと 1 つのファイルに入れて、持ち運べるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    '本文を Alt クリックすると、その行から編集に入ります',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    'フォルダごと書き出せるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    '同じものを 2 回取り込んだことが分かるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    '書くときの手つきが 4 つ増えました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    'アプリにノートの目次を見せられるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    'テンプレートを一覧から選んで入れられるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    '自分のテンプレートを作って、短縮語で呼び出せるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    '毎日・毎週・毎月・毎年の予定が書けるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    'つながりの図に、本文のリンクも出るようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    '見ているページを、ブックマーク 1 つで取り込めるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    'つながりが図で見えるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    'Word や Excel の形式のまま、Office から保存できるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-26 に落とした(原本は CHANGELOG)
    '2 ペインで整理しながら、その場でノートを作れます',
    // ⚠ 上限 20 を超えたので 2026-08-25 に落とした(原本は CHANGELOG)
    '何日かにまたがる予定を書けるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-25 に落とした(原本は CHANGELOG)
    '左のペインに「予定」が増えました(本文は消えません)',
    // ⚠ 上限 20 を超えたので 2026-08-25 に落とした(原本は CHANGELOG)
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    'AI に考えてもらった整理案を、まとめて当てられるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    '何が容量を食っているかが分かるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    'スマートフォルダを、語でも絞れるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    'スマートフォルダで「まだ終わっていない仕事」を集められるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    '書式を「操作を探す」から入れられるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    '設定だけを別の端末へ持っていけるようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-27 に落とした(原本は CHANGELOG)
    '本文の外部の画像を、手元に取り込めるようになりました',
    'やることの板に出るのは、日付を書いた項目だけになりました',
    // ⚠ 上限 20 を超えたので 2026-08-25 に落とした(原本は CHANGELOG)
    '別のウィンドウの変更と重なったとき、黙って上書きしなくなりました',
    // ⚠ 上限 20 を超えたので 2026-08-25 に落とした(原本は CHANGELOG)
    'カレンダー・やることの板・2 ペインが、別のウィンドウで開くようになりました',
    // ⚠ 上限 20 を超えたので 2026-08-25 に落とした(原本は CHANGELOG)
    'https:// の無いアドレスはリンクになりません。文中の URL は壊れなくなりました',
    // ⚠ 上限 20 を超えたので 2026-08-25 に落とした(原本は CHANGELOG)
    'アプリのパネルを開いても、書きかけと読んでいた場所が消えなくなりました',
    // ⚠ 上限 20 を超えたので 2026-08-25 に落とした(原本は CHANGELOG)
    '文書の情報が壊れていても、黙って消さなくなりました',
    // ⚠ 上限 20 を超えたので 2026-08-24 に落とした(原本は CHANGELOG)
    'カレンダーの日のセルと、いくつかの取りこぼしを直しました',
    // ⚠ 上限 20 を超えたので 2026-08-24 に落とした(原本は CHANGELOG)
    '行の色分けと、確認の色を直しました',
    '「ノートを渡して開く」を一度許すと、次から聞かれなくなりました',
    '起動できなくなる不具合を直しました(本文の検索も効くようになりました)',
    '括弧を閉じると二重になっていたのを直しました',
    '確認の画面が PKC 自身のものになりました',
    // ⚠ 上限 20 を超えたので 2026-08-23 に落とした(原本は CHANGELOG)
    '2 ペインのパネルを作り直しました(列・操作の並び・カーソル)',
    'やることの板が戻りました(カードはチェックリストの行です)',
    'チェックリストのチェックボックスが、押せるようになりました',
    'カレンダーが戻りました(日付は文書の情報に書きます)',
    '文書の情報(タグなど)が、編集中に消えなくなりました',
    'このアプリの保存領域に、端末ごとの名前が付きました',
    '2 ペインで、キーボードと整理の操作が使えます',
    'カレンダーが使えるようになりました(日付が効かない穴と、パネルの直し)',
    'やることの板で、完了したものを下に折りたたむようにしました',
    // ⚠ 上限 20 を超えたので 2026-08-22 に落とした(原本は CHANGELOG)
    '「2 ペインで整理」は、アプリの一覧から開きます',
    '2 ペインで整理できるようになりました',
    'フォルダの表を上下キーで送れます。Enter は「読む」から始まります',
    'フォルダの操作を OS のファイラに合わせ、貼った図も残るようになりました',
    '左のペインが「フォルダ」で開くようになり、まとめて選べます',
    'ショートカットキーが増え、自分で割り当て直せるようになりました',
    'スクリーンショットを本文にそのまま貼れるようになりました',
    'Word に入る図が、拡大しても粗くならなくなりました',
    '「閲覧用 HTML」「Markdown」「使っていない添付を消す」が設定へ移りました',
    'Word の書き出しが画面のページ設定に合うようになりました',
    'Word の書き出しに図とグラフが入るようになりました',
    'Word の書き出しに画像が入るようになりました',
    'Office で保存すると、PKC のノートに残るようになりました',
    'Office で同じ文書を 2 回保存しても、ノートが増えなくなりました',
    'ノートを Word(.docx)で書き出せるようになりました',
    'PDF が読める大きさで出るようになりました(別のウィンドウでも開けます)',
    '1 画面編集で、行の入力欄の高さと上下キーを直しました',
    'ボタンの見た目を整えました(本文のパネルが広くなりました)',
    '項目ごとに束ねて数える「集計」が使えるようになりました',
    'ノート同士をつなげるようになりました',
    'グラフ(chart)を本文に書けるようになりました',
    '本文から探せるようになりました(並び順とタグも)',
    '戻る・進むと、ペインの開閉ができるようになりました',
    '複数のタブで同時に使えるようになりました',
    'アプリの一覧から Office を開けるようになりました',
    'Office の設定が、ウィンドウを閉じても残るようになりました',
    'Office のメニューやドロップダウンが、マウスで選べるようになりました',
    'Office の画面が日本語になりました',
    '1 画面で編集(ライブエディタ)が最初の設定になりました',
    '添付の説明でも、文書の寄せの宣言が効くようになりました',
    '本文の添付参照から、その添付のノートへ飛べるようになりました',
    'お知らせの「閉じる」が見出しの行に移りました',
    'Office のウィンドウが固まったとき、お知らせするようになりました',
    'Office でダイアログを閉じると止まる問題を直しました',
    'Office でコピーすると操作が効かなくなる問題を直しました',
    'Office のウィンドウが画面いっぱいで開くようになりました',
    'Office のウィンドウの不具合を直しました',
    'Word / Excel / PowerPoint の添付を読めるようになりました',
    '本文の読み幅と印刷の紙を選べるようになりました',
    'フラグ画面とヘルプ画面ができました',
    '本文のコピーと、1 画面編集の操作が増えました',
    '本文のリンクが押せるようになりました',
    '本文の寄せと幅が、画面と配布物で揃いました',
    '設定に「このアプリのデータ」が増えました',
    '右のペインに「PDF」が増えました(紙に出す)',
    '別のウィンドウと重なったとき、板のチェックと設定が本文を消さなくなりました',
    '右のペインに「参照元」が増えました',
    '左のペインに「今日」が増えました',
    'Office で表示言語を変えたとき、開き直す道ができました',
    'Office で保存できない形式を、開いた時点でお知らせします',
    'ノートを PowerPoint(.pptx)で書き出せるようになりました',
    'ノートへのリンクを貼ると、押せるリンクになります',
    'Markdown の書き出しが、何のための形か分かるようになりました',
    '追記を、節の中へ入れられるようになりました',
    '履歴で、戻す前に中身を見られるようになりました',
    'パネルをまたいで作業が続くようになりました',
    'アプリへ渡したノートを、アプリから書き戻せるようになりました',
    '予定の時刻に、音で知らせられるようになりました',
    'お知らせが 1 件ずつ出るようになりました',
    /**
     * ⚠ 2026-09-07(#764): 枠が足りないので**いちばん古い 1 件**を落とした
     *   (user 裁定 2026-09-06「これでよい(古い順に出す)」)。
     *   ⚠ この 1 件は**配る前**である ── `git show v3.2.0:src/features/notice/notice-log.ts`
     *   に `2026-09-05-*` の id は 1 件も無い。原本は CHANGELOG に在る。
     */
    '保存した直後でも、いま書いた内容が使われるようになりました(書き戻し・予定・連絡先・集計・タグ・テンプレート)',
    /**
     * ⚠ 2026-09-07(#782): 枠が足りないので**いちばん古い 1 件**を落とした
     *   ── user 裁定 2026-09-06「これでよい(**古い順に出す**)」。
     * ⚠ この 1 件も**配る前**である(`git show v3.2.0:src/features/notice/notice-log.ts`
     *   に `2026-09-05-*` の id は 1 件も無い)。原本は CHANGELOG に在る。
     * 🔑 **束ねられなかったので落とした** ── 追記のスクロールは、この
     *   「追記欄を畳む」とも `2026-09-06-table-cell-fixes` とも別の話である。
     */
    '高さの足りない画面(スマホの横向きなど)では、追記欄を折りたたんだ状態で開くようになりました',
    /**
     * ⚠ 2026-09-07(#780): 枠が足りないので**いちばん古い 1 件**を落とした
     *   ── user 裁定 2026-09-06「これでよい(**古い順に出す**)」。
     * ⚠ この 1 件も**配る前**である。原本は CHANGELOG に在る。
     */
    'タブで区切った文字を貼ると、そのまま表になるようになりました',
    /**
     * ⚠ **2026-09-13(#854 段② ── 手持ちのファイルを開く)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-open-scan" …` → 698446e
     */
    '起動した直後に「アプリ」と「連絡先」が止まっていたのを直しました',
    /**
     * ⚠ **2026-09-15(#948 ── このアプリについて)に、いちばん古い 1 件が枠から出た**。
     * 🔑 `2026-09-13-app-group-icon-palette` は base commit(段 0 で確かめた 27072c1)の
     *   時点で main に在るので配布済み ── 原本は上の CHANGELOG に既に在る。
     */
    'グループの目印を、絵を並べた表から選べるようになりました',
    /**
     * ⚠ **2026-09-20(#1007 段① ── 起動のたびに軽く検める)に、いちばん古い 1 件が枠から出た**。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-15-place-line-route" …` → 2a2588b
     */
    '線の通り方(まっすぐ・直角・曲線)を選べるようになりました',
    // ⚠ 2026-09-21(#1029 段 A・B)で枠を超えたので落とした(配布済み: dc68117)
  'どのエンジンで実行するかの選び所が、いつも出るようになりました',
];

  it('🔴 アプリから落ちた分が、1 件残らず CHANGELOG に在る', () => {
    expect(DROPPED.length, '既知リストが空(空振り)').toBeGreaterThan(0);
    for (const title of DROPPED) {
      expect(headings, `落ちたお知らせ「${title}」が CHANGELOG から消えている`).toContain(title);
    }
  });

  it('🔴 CHANGELOG = いま配っている分 + 落ちた分(過不足なし)', () => {
    const want = new Set([...NOTICES.map((n) => n.title), ...DROPPED]);
    expect(want.size, '登記表と既知リストが重複している').toBe(NOTICES.length + DROPPED.length);
    // ⚠ **等値**で見る ── 「足りない」も「身に覚えのない見出しが増えた」も落とす
    expect([...headings].sort()).toEqual([...want].sort());
    // ⚠ 受け皿が登記表のコピーになっていないこと(落ちた分を本当に持っている)
    expect(headings.length, '受け皿が登記表のコピーになっている').toBeGreaterThan(
      NOTICE_KEEP_MAX,
    );
  });

  it('CHANGELOG の見出しが重複していない(同じ題名を 2 回残さない)', () => {
    expect(new Set(headings).size, `重複: ${headings.length - new Set(headings).size} 件`).toBe(
      headings.length,
    );
  });
});

/**
 * 🔴 **近道が指すボタンは、画面に実在する**(2026-08-19、`Alt+6` の死で判明)。
 *
 * 近道は「押しボタンを探して押す」形なので、⚠ **ボタンを帯から外した瞬間に無反応**
 * になる(`preventDefault` すらしないので手がかりが無い)。実際 2 ペインは #241 の
 * 訂正で帯から外れ、`Alt+6` は**1 度も効いていなかった**のに、お知らせ・マニュアル・
 * `shell.ts` のコメントが**3 つとも「効きます」**と言っていた。
 *
 * ⚠ **見るのは「常に画面に在る帯」だけ**(`set-view` / `toggle-pane`)── 本文の
 *   「編集」ボタンのように**ノートを開いていないと出ない**ものまで要求すると、
 *   成り立たない条件になる(§1「主張そのものが成り立たない」)。
 *   🔑 そして**実際に壊れたのは帯の側**である。
 */
describe('近道の押し先が画面に在る', () => {
  it('🔴 帯を指す近道は、全部その帯に当たる', () => {
    const body = /const SHORTCUT_BUTTON: Readonly<Record<string, string>> = \{([\s\S]*?)\n\};/
      .exec(BINDER)?.[1];
    expect(body, '近道の対応表を読めていない(空振り)').toBeDefined();
    const table = [...body!.matchAll(/'([a-z0-9-]+)':\s*'([^']+)'/g)].map(
      (m) => [m[1]!, m[2]!] as const,
    );
    expect(table.length, '対応表が空(空振り)').toBeGreaterThan(5);
    // 帯(常設)を指すものだけ ── 状態で出たり消えたりする押し先は対象外
    const band = table.filter(([, sel]) => /set-view|toggle-pane/.test(sel));
    expect(band.length, '帯を指す近道を 1 つも読めていない(空振り)').toBeGreaterThan(2);
    const dead = band
      .filter(([, sel]) => root.querySelector(sel) === null)
      .map(([cmd, sel]) => `${cmd} → ${sel}`);
    expect(dead, '押す先が帯に無い近道がある(無反応になる)').toEqual([]);
  });

  /**
   * 🔴 **`#pkc?view=` の表が、いま開ける面と 1 対 1**(#300 段②、2026-08-22)。
   *
   * ⚠ 面を足すと `deep-link.test.ts` の全数 test は `VIEW_MODES` を読むので
   *   **自動で追随して緑**になる ── マニュアルの表にだけ載らない。
   *   逆に面を畳むと、**存在しない名前を案内し続ける**。
   * 🔑 だから**両向きを等値で**見る(片方だけ増やしても落ちる)。
   */
  it('🔴 マニュアル「開いたときの画面を指定する」 の表が、アドレスから開ける面と 1 対 1', () => {
    const manual = readFileSync('docs/manual.md', 'utf-8');
    const section = sectionByTitle(manual, '開いたときの画面を指定する');
    expect(section, 'マニュアルに「開いたときの画面を指定する」が無い').not.toBeNull();
    const rows = [...section!.matchAll(/^\| `([a-z]+)` \| (.+?) \|$/gm)];
    expect(
      rows.map((m) => m[1]!).sort(),
      'マニュアル「開いたときの画面を指定する」 の名前が、アドレスから開ける面と食い違う',
    ).toEqual([...openableViewNames()].sort());
    for (const m of rows) {
      expect(m[2], `${m[1]} の呼び名がマニュアルと食い違う`).toBe(viewModeLabel(m[1] as ViewMode));
    }
  });

  /**
   * 🔴 **数はコードから引く**(#421 段①。CLAUDE.md §7)。
   *
   * ⚠ マニュアルに「8 つまで」と**書き写した**時点で、同じ値が 2 か所に在る ──
   *   `MAX_SMART_TAGS` を動かしても doc は黙って古いままで、user は
   *   **在りもしない上限**を読むことになる。
   * 🔑 見るのは**断り文そのもの**(`smartCondError`)── 製品が画面に出す字と
   *   マニュアルが約束する数を、同じ 1 か所から引かせる。
   */
  it('🔴 マニュアルの「条件は N つまで」が、実装の上限と一致する', () => {
    const manual = readFileSync('docs/manual.md', 'utf-8');
    // 🔑 見出しの名前ではなく**上限を書いた文**から節を探す
    const section = sectionContaining(manual, '条件は **');
    expect(section, 'マニュアルにスマートフォルダの条件の上限を書いた節が無い').not.toBeNull();
    const m = /条件は \*\*(\d+) つまで\*\*/.exec(section!);
    expect(m, 'マニュアルが条件の上限を書いていない').not.toBeNull();
    expect(m?.[1], 'マニュアルの上限が実装と食い違う').toBe(String(MAX_SMART_TAGS));
    // 🔑 画面に出る断り文も同じ数から作る(user が読む字と doc を割らない)
    expect(smartCondError('limit'), '断り文が上限を言っていない').toContain(
      String(MAX_SMART_TAGS),
    );
  });
});

/**
 * 🔴 **マニュアルだけの窓の節(§4-4)は、起きないことを書かない**(2026-09-02 hotfix、#648 の
 * 着地前レビューが拾った)。1 稿目は「窓で F5 を押しても同じです」と書いていたが、F5 は
 * 読んでいた所を**保たない**(節の印があればその節の頭、無ければ先頭)。user はその行を読んで
 * F5 を押し、読んでいた所を失う。
 * ⚠ 変異試験で SURVIVED になった(M8)ので pin を置く ── 節に**閉じて**見る(file 全体だと
 *   別の面の「同じです」に満たされる ── CLAUDE.md §1「面へスコープする」)。
 */
describe('マニュアルだけの窓の節(§4-4)の主張', () => {
  // 🔑 「窓」の説明は 3 つの節に分かれている ── 3 つで 1 組として読む(節を統合したら、ここも直す)
  const section = ['マニュアルだけのウィンドウ', 'マニュアルのウィンドウを再び', 'マニュアルのウィンドウに配色']
    .map((t) => {
      const s = sectionByTitle(MANUAL, t);
      if (s === null) throw new Error(`マニュアルに「${t}」の節が無い(空振り)`);
      return s;
    })
    .join('\n');

  it('🔴 F5 で読んでいた所が残るとは言わない(残らない)', () => {
    expect(section.length, '節が見つからない(空振り)').toBeGreaterThan(500);
    expect(section, 'F5 を「同じ」と言っている(読んでいた所は保たない)').not.toMatch(
      /F5\*{0,2} を押しても同じ/,
    );
    expect(section, 'F5 で読んでいた所へ戻らないことを書いていない').toContain(
      '読んでいた所を保ちません',
    );
  });

  it('「入れ替えました」の説明は 1 か所(同じことを 2 度書かない)', () => {
    expect(section.split('入れ替えました').length - 1).toBe(1);
  });
});

/**
 * 🔴 **戻らない物の一覧が、縮んでも鳴る**(#1006。着地前の変異試験 M6 が教えた)。
 *
 * ## なぜ要るのか
 *
 * `REBUILD_LOST` は「押す前の窓」と「終わった後の字」で**同じ語を使う**ための
 * 集約である(§7)。⚠ ところが、それを検める test は**どれも
 * `for (const lost of REBUILD_LOST)` の形**で書かれていた ──
 * 🔴 **配列から 1 つ落とすと、窓の字も、見に行くループも、同時に縮む**ので、
 * 「一致している」という主張は**最後まで成り立ってしまう**
 * (CLAUDE.md §1「期待値を実装と同じ文法の別の綴りで組むと、同じ盲点を共有する」の
 * **配列版**)。⚠ `length > 0` の空振り防止も、**3 → 2 の縮みには反応しない**。
 *
 * ## だから「別の観測」から期待値を作る
 *
 * 🔑 マニュアルの表は **`REBUILD_LOST` を 1 行も参照していない** ── user に配る
 * 正本なので、コードだけを縮めれば**必ず食い違う**。
 * ⚠ お知らせ(`notice-log.ts`)は使わない ── **配ったら書き換えない**約束なので、
 * 後で 1 つ足す日に**直せない側**を期待値にしてしまう。
 */
describe('作り直しで戻らない物(#1006)', () => {
  /** 作り直しの節。⚠ 空振り防止 ── 節そのものが消えたら、ここで落とす(0 行を「一致」と読まない)。 */
  const rebuildSection = (): string => {
    const seg = sectionByTitle(MANUAL, 'ノートの保存データを作り直す');
    expect(seg, 'マニュアルに「ノートの保存データを作り直す」の節が無い').not.toBeNull();
    return seg!;
  };

  /** マニュアルの「中身を残して、作り直す」の表から、戻らない行だけを引く。 */
  const lostRowsInManual = (): string[] => {
    const seg = rebuildSection();
    return seg
      .split('\n')
      .filter((l) => l.startsWith('| ') && l.includes('戻りません'))
      .map((l) => (l.split('|')[1] ?? '').replaceAll('**', '').replaceAll('🔴', '').trim());
  };

  it('🔴 マニュアルの「戻らないもの」と、実装の一覧が等値である', () => {
    const inManual = lostRowsInManual();
    // ⚠ 空振り防止 ── 表そのものを引けていなければ、この検査は何も見ていない。
    //   （#1087 で「戻らない」行は 0 になった ── 表の存在は下の it が「戻ります」の行で見る）
    const seg = rebuildSection();
    expect(
      seg.split('\n').filter((l) => l.startsWith('| ') && l.includes('戻ります')).length,
      'マニュアルの表を引けていない（戻る行も 0 件）',
    ).toBeGreaterThan(3);
    // 🔴 **等値**で見る ── 「含む」だと、コード側だけ縮めても素通りする
    expect([...inManual].sort()).toEqual([...REBUILD_LOST].sort());
  });

  it('⚠ 引き方が効いている ── 戻る行を拾っていない', () => {
    // 🔑 同じ表に「🟢 戻ります」の行が在る ── それを拾っていたら、引き方が広すぎる
    const seg = rebuildSection();
    expect(seg, '前提が崩れている ── 表に「戻ります」の行が無い').toContain('🟢 **戻ります**');
    for (const row of lostRowsInManual()) {
      expect(row, `戻る行まで拾っている: ${row}`).not.toContain('戻ります');
    }
  });
});

/**
 * 🔴 **左下 3 帯のボタンは、もう鍵の数字を名前に持たない**(#1054 段②。
 * 着地前レビュー)。
 *
 * ⚠ 図案だけの均一なタイルにする前は、ボタン自身が「F9 プレビュー」のように
 *   **鍵の数字を文言に含んで**いた ── いまは図案 + 呼び名だけで、鍵は `title`
 *   の末尾に括弧で足すだけ(押しても画面に数字は出ない)。マニュアルの
 *   「いちばん下の **F9 プレビュー** を押すと…」は、この移行に**1 行だけ**
 *   取り残されていた(#1054 段②-2)。
 * 🔑 **1 件直して終わりにしない** ── 「F<番号> <いまの呼び名>」という書き方を
 *   全数で捜す。3 帯(作る / ノート全体 / 2 ペインの操作)の呼び名を並べたのは、
 *   次に同じ書き方でどれかが取り残されても、この検査が全部を見ているからである。
 */
describe('左下 3 帯は鍵の数字を名前に持たない(#1054 段②-2)', () => {
  const STALE_KEY_LABELS = [
    // 2 ペインの操作(dual-commands。方向つきの言い換え前の素の呼び名)
    'コピー',
    '移す',
    '名前',
    'フォルダ',
    'ノート',
    'ゴミ箱',
    'プレビュー',
    // 作る(create-bar)の道具
    '今日',
    '添付',
    '録音',
    '画面録画',
    '時間を計る',
    // ノート全体(collection-bar)
    '取り込む',
    'バックアップ',
    '操作を探す',
    '集計',
    'システム',
    'フラグ',
    'ヘルプ',
  ] as const;

  it('🔴「F<番号> <呼び名>」の形がマニュアルに 1 つも無い', () => {
    for (const label of STALE_KEY_LABELS) {
      // ⚠ `\s*` は空白だけ ── 表の `**F7** | フォルダを作る` のような
      //   区切り(`**` / `|`)を跨いでは当たらない(空振り防止:直に試して確認済み)
      const re = new RegExp(`F\\d{1,2}\\s*${label}`);
      expect(MANUAL, `"F<番号> ${label}" の形が残っている`).not.toMatch(re);
    }
  });

  // 🔑 空振り防止 ── 直す前の綴りを検査自身に埋め込まず、実際に検出できることを見る
  it('⚠ 検出できる(直す前の綴りで試すと落ちる)', () => {
    const probe = `${MANUAL}\nいちばん下の **F9 プレビュー** を押すと`;
    expect(probe).toMatch(/F\d{1,2}\s*プレビュー/);
  });
});
