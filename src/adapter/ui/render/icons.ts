/**
 * ボタンの図案 ── **経緯**(絵文字 → 単色 SVG → 単色書体 → **色つき duotone 書体**)。
 *
 * 🔴 **いまの実装は「Phosphor Duotone の部分集合(woff2)の 2 文字重ね」である。**
 *   ⚠ この節は**なぜそうなったか**だけを残す ── 実装そのものは下の `setIcon` を読む。
 *   ⚠ 2026-09-11 に**ここを直し忘れていた**(着地前レビュー 6):この上の段落は
 *     「🔑 だから **inline SVG で描く**」「`createElementNS` は parser を通らない」と
 *     書いたままで、**file の中で正面から矛盾していた**。
 *     🔑 CLAUDE.md 2026-08-29「**中身を足したら冒頭の要約も直す**」── 直さないと、
 *     次に読む人が冒頭だけ読んで**逆の理解**をする。
 *
 * ## ① 絵文字をやめた(P9 段③)
 *
 * > user 指示 2026-08-03「**アイコンや絵文字を使ってください**」
 * > 「**絵文字を使うとボタンの高さが合わないから、UI デザインとして
 * > ボタンサイズ揃えはしてください**」
 * > 「**地は無彩色、色は情報にだけ使う**」
 *
 * 🔴 **絵文字は上の 2 つの指示に同時に反する**:
 *  ① **多色**で、しかも `color` を無視する ── 情報を持たない所に色を撒き、
 *     テーマを変えても追従しない(端末風の暗い地に、明るい紙色の 📄 が乗る)
 *  ② **書体ごとに字幅と行送りが違う** ── 前の版は CSS で 1.15em の箱に押し込めて
 *     **症状**を抑えていたが、原因は残っていた(OS が変われば別の書体が来る)
 *
 * ## ② 単色 SVG をやめた(#770 段①、2026-09-11)
 *
 * > user 要望 2026-09-07:「**アイコン類にマテリアルデザインアイコン(woff2)を
 * > 採用したい / 内部的にはリガチャで表示できないってことがないようにしたい**」
 *
 * 🔑 **①の 2 つの理由は、書体を同梱すれば消える** ── 単色で、字幅が一定で、
 *   OS ごとの差が無い(**こちらが配る 1 つの書体**しか使わない)。
 * ⚠ 代わりに依存が 1 つ増えた:「**その書体が届いていること**」──
 *   だから同梱し(外から取りに行かない)、`font-display: block` にしてある。
 * 🔴 **リガチャは使わない。符号位置で置く。** リガチャだと書体が届く前に
 *   `settings` という**英単語がそのまま出る** ── 符号位置なら最悪でも**豆腐(□)**で、
 *   読めてしまう字にはならない(user の「出ないことがないように」への答え)。
 *
 * ## ③ ルールは緩めてある(P10、user 指示 2026-08-05)
 *
 * > 「アイコンのルールは電子カルテの導入を過剰にルール化したせいで**無味**に
 * >  なっています。私はそれを望みません。ルールを変え、**みやすく使いやすい**のを
 * >  心がけてください」
 *
 * ⚠ 最初の版は「地は無彩色、色は情報にだけ」を**図案にまで機械適用**していたが、
 *   あの指示は**地**の話で、図案を漂白しろという意味ではない。
 *   🔑 **意味を持つ色は使う** ── 種別(何のノートか)と危険(消える操作)は情報である。
 *   値は CSS 側の token が決め、`currentColor` の仕組みをそのまま使う。
 * ⚠ **失ったもの**(書体にしたので取り戻せない)は `symbols.ts` の表に書いてある
 *   ── 絵の中の 2 色(`solid` / `soft`)と、線の太さの px 固定。
 * ⚠ 図案だけのボタンを作らない ── 意味は隣の**文字**が持つ。
 *
 * ## ⑥ 例外:3 つの帯だけ図案だけにする(#1054 段②、2026-09-25)
 *
 * 裁定(#1046 コメント 5833269607 / 5833340597。こちらの解釈)「作る帯・ノート全体の
 * 帯・2 ペインの操作行は、同じ大きさの正方形タイルへ統一してよい」。
 *
 * ⚠ 「意味は隣の文字が持つ」の例外を作るので、代わりを 3 つ揃える:
 *   ① 名前は**器の中に残す**(`[data-pkc-field='label']` / `'cmd-label'`。
 *     見た目だけ隠す ── 読み上げと既存の `textContent` 検査を壊さない)
 *   ② `title` に**近道の鍵**が付くときは括弧で足す(`hintTitle` / 既存の
 *     `[chord] 説明` を踏襲)
 *   ③ **長押し**(触る端末)で、その帯の全操作を名前つきで一覧するメニューを出す
 *     (`long-press.ts` の `LONG_PRESS_BAR_TILE`、`binder.ts` の `openBarTileMenu`)
 * ⚠ 目印は `data-pkc-bar-tile`(**`data-pkc-tile` とは別の属性**)── 後者は
 *   アプリの一覧タイルの並べ替え(#857)が値に lid を持つ形で既に使っており、
 *   同じ名前にすると長押しが「並べ替えモード」に化ける(CLAUDE.md §7 の型)。
 *
 * ## ④ 単色書体を duotone へ替えた(#1054 段①、2026-09-25)
 *
 * 裁定(#1046 コメント 5833340597。こちらの解釈)「いまの Material のアイコンは
 * 単色で色味に欠け、使っていて気分が上がらない。**書体はこちらのセンスで選んでよい**」。
 *
 * 🔑 選んだのは **Phosphor Duotone**(MIT)── 下地(薄い色)+ 線(濃い色)の 2 枚重ねで、
 *   下地の色を**操作の種類**(作る / 録る / 取り込む・保存 / 探す・集計 / システム / 危険)
 *   ごとに塗り分ける(`symbols.ts` の `IconTone`)。線は今までどおり `currentColor` ──
 *   危険操作・種別チップの上書きは**そのまま効く**(`app.css` の該当規則)。
 * ⚠ **符号位置は Phosphor のものをそのまま使わない** ── `scripts/build-icon-font.mjs` が
 *   `symbols.ts` の並び順から**こちら側の私用領域へ付け替える**(remap)。
 * ⚠ **1 絵につき符号位置が 2 つ**(下地・線)になった ── `setIcon` が書く
 *   `data-pkc-symbol` は変わらない(絵の名前は 1 つのまま)。
 *
 * ## ⑤ 色をはっきり見せる。tone は action が決める(#1054 段①-2、2026-09-25)
 *
 * > user 裁定(解釈)「④の色は screenshot でほぼ見えない。はっきり見せつつ、
 * > 落ち着いた業務画面の雰囲気は保て」
 *
 * ④ は「線 = 常に `currentColor`、下地だけ tone 色を 0.4 の薄さで敷く」だった ──
 * だから screenshot での差がほぼ無かった。いまは**線も tone 色**にし
 * (create/capture/io/find/system/danger の 6 系統。WCAG 1.4.11 の非文字
 * コントラスト 3:1 を実測して満たす ── `tokens.css` の `--pkc-tone-*` の
 * 注記を見よ)、下地は同じ色を 0.32 の不透明度で敷く。`kind` / `neutral` は
 * 従来どおり(線は `currentColor`、下地は薄い)。
 * ⚠ **tone は絵ではなく action が決める**ようにもした ── 下の `ACTION_TONES`
 *   (同じ絵でも、使う action が違えば tone が変わりうる)。
 */

import { PKC_SYMBOLS, type IconName, type IconTone } from '@features/icon/symbols';

export type { IconName, IconTone };

/**
 * `data-pkc-action`(または `iconKey`)→ 図案。
 *
 * ⚠ **生きている鍵だけ置く**。前の版は 22 件のうち **9 件が死んでいた**
 * (`set-view:detail` / `:filer` / `:launcher` は P8 段⑤ で上の帯から面の切替が
 * 消えて以降どこからも引かれず、`show-trash` / `restore-trash` / `purge-trash` /
 * `filer-root` / `append-section` は filer と append-box が手組みしていた)。
 * 死んだ表は「在るのに効かない」ので、次に触る人を惑わせる。
 */
export const ACTION_ICONS: Readonly<Record<string, IconName>> = {
  /**
   * 🔴 **「集計」は `list`(≡)ではなく `chart`**(#1054 段②-2)。⚠ `≡` は
   *   「メニュー」と読まれる ── 集計は数え上げ・グラフの面なので、意味が伝わる絵に変える
   *   (`list` は、かつて左の列の「一覧」タブの図案だった。#813 段③ でタブごと外した)。
   */
  'set-view:query': 'chart',
  /**
   * ⚠ **`set-view:dual` は置かない**(2026-09-05 に落とした)── 2 ペインは上の帯
   * (`VIEW_BUTTONS`)ではなく**アプリのタイル**から開くので、この鍵を引く者が
   * どこにも居なかった。上の「生きている鍵だけ置く」の実例。
   * 🔑 等値 pin は `tests/adapter/icons.test.ts`(シェルが実際に描く面と突き合わせる)。
   */
  'set-view:settings': 'settings',
  'set-view:flags': 'flag',
  'set-view:help': 'help',
  'open-palette': 'search',
  /** このノートの中だけを探す小さな欄(#1163 依頼 163)── 「探す」の虫眼鏡と同じ図案。 */
  'find-in-note': 'search',
  'import-file': 'arrow-in',
  /** 外部の画像を手元へ取り込む(#264 段①)── **入ってくる**向きなので取込と同じ図案。 */
  'adopt-external-images': 'arrow-in',
  'export-archive': 'archive',
  'export-html': 'globe',
  /** 配布パッケージ(#2098 後半)── 閲覧用 HTML と同じ「渡して読む」形なので同じ図案。 */
  'export-site': 'globe',
  'export-portable': 'archive',
  /** PKC2 の HTML で書き出す(台帳 #1416)── PKC3 入り HTML と同じ「1 つにまとめる」図案。 */
  'export-pkc2-html': 'archive',
  'export-markdown': 'page',
  'export-markdown-folder': 'page',
  /** 構成(目次の形)を写す ── 中身ではなく**並び**を渡すので一覧の図案。 */
  'export-structure': 'list',
  'export-entry-docx': 'page',
  'export-entry-pdf': 'printer',
  /** PowerPoint で出す(#1054 段①-2)── 書き出し 3 兄弟(Word/PDF/PowerPoint)の
   *  最後の 1 つ。⚠ **段①では無地だった**(review 指摘。3 つのうち 2 つにしか絵が無い)。 */
  'export-entry-pptx': 'presentation',
  'purge-orphan-assets': 'broom',
  'create-entry': 'plus',
  'attach-file': 'clip',
  /** 録音・画面録画(#413)。⚠ 止めるのは**四角**(世界共通の停止)。 */
  /**
   * 🔴 **「今日」と「時間を計る」は、2026-09-21 まで無地だった**(#1029 段 A)。
   * ⚠ 「今日」は `iconButton('open-today', '今日を開く', 'calendar')` と**図案の名前**を
   *   第 3 引数に渡していたが、そこは **`ACTION_ICONS` の鍵**を書く所である ──
   *   `ACTION_ICONS['calendar']` は無いので `undefined` になり、**器ごと出ていなかった**。
   *   飾るつもりで書いた字が、1 文字も効いていない形である(§1 の空振り)。
   * 🔑 だから鍵の側に登記する ── 呼び側は第 3 引数を書かない(`iconButton(action, label)`)。
   *   門は `tests/adapter/icons.test.ts`「第 3 引数の鍵は登記に在る」。
   */
  // 🔴 #852 案 5(B)── 下のアプリの一覧の「予定表」(カレンダー)と同じ絵が並び、時計は「履歴」と重なるので、「今日」を表す太陽にする
  'open-today': 'sunny',
  'open-today-as': 'sunny',
  'create-from-template': 'snippet',
  'start-timer': 'timer',
  'start-audio-capture': 'mic',
  'start-screen-capture': 'monitor',
  'stop-capture': 'stop',
  'discard-capture': 'trash',
  /**
   * 🔴 **計るのとアラームの帯にも、同じ絵を付ける**(#1029 段 D-1、2026-09-21)。
   *
   * ⚠ 直す前は**収録の帯だけ**に絵が在った ── 同じ字(「止める」「捨てる」)の
   *   ボタンが、収録では絵つき・計るでは無地で**並びの中で混ざって見えていた**。
   *   ⚠ 絵の無いほうは字の始まりがずれるので、**弱い操作に見える**。
   * 🔑 **新しい絵は焼き足していない** ── 停止・ごみ箱・ノート・× は既に書体に在る。
   *   絵は**区別が付くときだけ**足す(区別の付かない絵を並べると、2026-09-05 の実測
   *   「50 個のうち 23 個が完全に同じ見た目」を絵でもう一度作ることになる)。
   */
  'stop-timer': 'stop',
  'discard-timer': 'trash',
  /** アラームの「開く」は**その予定を書いたノートを開く** ── 行き先を絵で言う。 */
  'open-alarm': 'note',
  'dismiss-alarm': 'close',
  'start-edit': 'pencil',
  /**
   * 🔴 **閲覧画面の上部のバーの標準**(#2177 段 0。正本 `docs/development/ui-toolbar-menu-standard-2026-12.md`)。
   * Tier 2・3 はアイコンのボタン(名前は器の中に残し、見た目だけ隠す)── どれも実際に描く鍵である。
   */
  'open-copy-menu': 'copy',
  'open-view-menu': 'columns',
  'open-note-menu': 'more',
  'print-layout-chip': 'printer',
  // 日付ノートの移動と道具(`render/day-nav.ts`。向きごとに絵が違うので鍵を分ける)
  'day-prev': 'chevron-left',
  'day-next': 'chevron-right',
  'carry-over-tasks': 'carry',
  'expand-task-set': 'check-box',
  /**
   * 🔴 **追記欄のコンポーザーカードの下段**(#2170 段 1)── `＋`(添付・挿入の一覧)/ 元に戻す / 音声入力 / 円形の送信。
   * 🔑 一覧の項目(`append-insert`)は項目ごとに絵が違うので、絵は項目の表(`append-menu.ts`)が持つ ── ここの鍵は一覧に無い時の既定。
   */
  'open-append-menu': 'plus',
  'undo-append': 'reset-view',
  'append-voice': 'mic',
  'append-entry': 'send',
  'append-insert': 'plus',
  // スマホ・タブレットの上部のバー(`render/shell.ts` が 1 度だけ組む)
  'phone-back': 'back',
  'phone-info': 'info',
  'phone-menu': 'more',
  'phone-note-tabs': 'stack',
  'commit-edit': 'check',
  'cancel-edit': 'close',
  'export-entry': 'arrow-out',
  // 🔑 全体の「閲覧用 HTML」(`export-html`)と**同じ図案** ── 同じ形の物である
  'export-entry-html': 'globe',
  'export-folder-site': 'globe',
  'export-entry-markdown': 'page',
  'copy-entry-mail': 'mail',
  /**
   * 印刷イメージを画像にする(#2132)── 撮る絵(カメラ)を PNG の書き出しに。新しい絵は焼き足していない。
   * 🔑 コピーの方(`copy-entry-image`)は #2177 段 2 で「コピー」の絵を付けた(一覧の項目は必ず絵を持つ ── 標準書 §7。下の表)。
   */
  'export-entry-png': 'camera',
  'export-entry-srt': 'page',
  /**
   * 🔴 **右の列の常設ボタンの図案**(#1029 / #501。user 裁定 2026-11-03)── 段 D-2 で全部外した図案のうち、
   *   毎日使う代表だけを戻す(#2177 段 2 で、操作のカードと一覧の元はすべて絵を持つ形にした ── 下の表)。⚠ **互いに別の絵**にする(履歴の時計と、今日の太陽に重ならない)。
   *   新しい絵は焼き足していない(既存の書体の中から選んだ)。
   */
  'copy-entry-ref': 'copy',
  'copy-entry-link': 'link',
  'copy-plain-markdown': 'code',
  // 🔴 「別のウィンドウで開く」── 2 ペインの「移す」(`dual-move` = `move`)と取り違えない。候補と選んだ理由は commit 本文
  'open-note-window': 'flight',
  'open-export-menu': 'arrow-out',
  'open-collection-export-menu': 'arrow-out',
  'delete-entry': 'trash',
  'open-trash': 'trash',
  // 🔴 メッセージの入口(左のバーの一番下。バッジが付く。`message-entry.ts`)
  'toggle-message-popover': 'chat',
  // まとめてゴミ箱へ(#240 段③)── 1 件の削除と**同じ図案**(同じ意味だから)
  'delete-selected': 'trash',
  /** 図を保存(`mermaid-hydrate` が手組みしていた ⬇ をここへ寄せた)。 */
  'save-diagram': 'arrow-down',
  /** 種類を選ぶ(分割ボタンの ▼)。 */
  'create-menu': 'chevron-down',
  /** 起動(囲いの中)。 */
  'launch-asset': 'play',
  /** 素のまま起動(同一オリジン)── 地球で「外の決まりで動く」を示す。 */
  'launch-asset-raw': 'globe',
  /** 目次を見せて起動(#195)── 見せるのは**一覧**なので箇条書きの図案。 */
  'launch-asset-extension': 'list',
  /** Office で開く(#88 / O3-c)── 開くのは**文書**なので紙の図案。 */
  'open-office': 'page',
  /** 元の md へ書き戻す(2026-08-05)。⚠ **外へ出す**向きなので書出しと同じ図案。 */
  'write-back-file': 'arrow-out',
  /** 並べ替え(2026-08-06。user 報告 2-10)── 同じ親の下で隣と入れ替える。 */
  'move-order-up': 'chevron-up',
  'move-order-down': 'chevron-down',
  /**
   * 🔴 **2 ペインの操作行(#1054 段②)**── `dual-filer.ts` の `renderCommands` が
   *   `ACTION_ICONS` / `setActionIcon` を直に読む(`iconButton` を通さない ──
   *   鍵と語を分けた独自の構造を持つため)。
   */
  'dual-copy': 'copy',
  'dual-move': 'move',
  'dual-rename-begin': 'rename',
  'dual-mkdir': 'folder-plus',
  'dual-mknote': 'note-plus',
  'dual-delete': 'trash',
  'dual-preview-toggle': 'eye',
  /** 選択の履歴(#190)── ブラウザの戻る・進むと同じ図案にする。 */
  'nav-back': 'chevron-left',
  'nav-forward': 'chevron-right',
  /** 最近開いたノート(#2177 段 2。字の ◷ を置き換えた)── 時を遡る時計。 */
  'open-recent': 'history',
  /** 並びの向きを逆にする(#2177 段 2。字の ⇅ を置き換えた)。 */
  'toggle-entry-sort-desc': 'sort',
  /** 一覧で選んだノートの「タグ ▾」「書き出す ▾」(#2177 段 2。字の「▾」を置き換えた)。 */
  'toggle-bulk-tag': 'tag',
  /** 予定表のバー(#2177 段 2。標準書 §4.4)── 月の送りは日付ノートの前の日 / 次の日と同じ絵(`day-prev` / `day-next`)。 */
  'schedule-today': 'today',
  'schedule-print': 'printer',
  /** SQL の画面のバー(#2177 段 2。標準書 §4.4)。 */
  'run-sql': 'play',
  'sql-history-menu': 'history',
  'sql-to-note': 'note-plus',
  'sql-export-menu': 'arrow-down',
  'sql-schema-to-note': 'database',
  // #2177 段 2: 連絡先(主の「追加」と、見えている分の書き出し)
  'contacts-quick-add': 'contact-card',
  'export-vcards': 'arrow-down',
  // #2177 段 2: 関係グラフ(説明の長いボタンはアイコンだけにし、名前は aria-label と title で言う)
  'graph-open-board': 'board',
  'graph-open-wide': 'open-wide',
  'open-selection-export': 'arrow-out',
  /** 画像を別窓で見る(#192)。⚠ 「開く」の仲間なので起動と同じ図案は使わない */
  'view-asset': 'grid',
  /** 画像に描き込む(#683 段③)── 「編集」の鉛筆(`start-edit`)と取り違えないよう、絵を描く道具の図案。 */
  'draw-on-image': 'palette',
  /** 関係(#185)── 足すのは plus、消すのは close(既存の意味と揃える)。 */
  'add-relation': 'plus',
  'remove-relation': 'close',
  /**
   * タグ(#494)。⚠ **関係と同じ図案にする** ── どちらも「この 1 件に足す /
   * この 1 件から外す」なので、別の図案にすると 2 種類の物として覚え直させる。
   */
  'add-tag': 'plus',
  'untag-entry': 'close',
  /** 本文の置換(#191)── 書き換えるので鉛筆と同じ仲間の図案にする。 */
  'toggle-replace': 'pencil',
  'replace-all': 'check',
  /**
   * 🔴 **右の列の一覧(「その他」「書き出す」「アプリで開く」)の項目は「アイコン + 名前」**(#2177 段 2。標準書 §7)。
   *   一覧の項目は隠した元のボタンの絵を写す(`menuItemFromButton`)ので、元のボタンはどれも絵を持つ。
   */
  'show-history': 'history',
  'open-app-menu': 'apps',
  'open-inspector-more': 'more',
  'open-collection-more': 'more',
  'stack-load': 'stack',
  'export-folder': 'archive',
  'copy-entry-image': 'copy',
  'rename-entry-begin': 'rename',
  'move-to-folder': 'move',
  'duplicate-entry': 'note-plus',
  'change-entry-kind': 'replace',
  'create-in-folder': 'folder-plus',
  'note-label-set': 'tag',
  'export-sync-diff': 'arrow-out',
  'export-sync-diff-all': 'arrow-out',
  'toggle-plan-apply': 'tools',
  'diff-with-history': 'columns',
  'open-in-sql': 'database',
  /**
   * 🔴 **ペインの開閉の図案はここに置かない**(#609 で消した。2026-08-30)。
   *
   * ⚠ 直す前は `'toggle-pane:sidebar': 'chevron-left'` などが在ったが、
   * **`src` / `tests` 全体で参照 0 件**だった ── 掴む帯は `shell.ts` で
   * 手組みするので `iconButton` を通らず、**この山形は 1 度も画面に出ていない**。
   * 🔑 死んだ登記は「そこに在る」と次に読む人へ嘘をつくので消す
   * (帯の見た目は `app.css` の `[data-pkc-region='pane-grip']::after`)。
   */
};

/**
 * 🔴 **tone は action が決める。絵(glyph)ではない**(#1054 段①-2、2026-09-25)。
 *
 * 裁定(#1046 コメント、こちらの解釈)「いまの色は screenshot でほぼ見えない ──
 * 色をはっきり見せて、業務画面の落ち着いた雰囲気は保て」。
 *
 * ⚠ 段①は `symbols.ts` の `tone` を**そのまま**生成 CSS(`data-pkc-symbol` ごと)へ
 * 焼いていた ── だから**絵 1 つに tone は 1 つ**しか持てず、たとえば `page`
 * (Word 書き出し / 種別チップ text / Office で開く …)は**どこで使っても同じ tone**
 * になっていた。⚠ 着地前レビューが指摘した取り違えは、まさにこの制約から来ていた
 * (`launch-asset` が `play` の既定 tone `capture` を背負ってしまい、実際は
 * 「アプリを開く」= 入出力の仲間)。
 *
 * 🔑 だから **`iconButton` が action ごとにここを引き、無ければ絵の既定値
 * (`PKC_SYMBOLS[name].tone`)へ落ちる**(`setIcon` が先に既定値を書き、
 * `iconButton` が上書きする)。表に無い action は絵の既定 tone のまま ──
 * ここは**絵の既定と食い違う action だけ**を書く(食い違わない大多数を
 * 並べ直すと、次に絵を変えた日にどちらが正本か分からなくなる。CLAUDE.md
 * 「三行の重複 > 早すぎる抽象化」の逆:ここは**差分だけ**を持つのが正しい抽象化)。
 *
 * ⚠ **鍵は `action`(`data-pkc-action`)であって `iconKey` ではない** ──
 * `create-entry` は `iconKey` が `archetype:${種類}`(選んだ種類の絵)に変わっても
 * `action` は常に `create-entry` なので、ここで 1 回書けば**どの種類を選んでも**
 * 「作る」の色になる。
 *
 * | tone | ここに載る action(理由) |
 * |---|---|
 * | `create` | `create-entry`(+ ノート。既定は `kind` = 選んだ種類の絵)/ `pick-create-kind`(同じ創作メニューの選択肢 ── 揃えて 1 つの用事に見せる) |
 * | `io` | `attach-file`(`clip` の既定は `kind`)/ `export-entry-docx`・`export-entry-pptx`(`page`/`presentation` の既定は `kind`)/ `export-markdown`・`export-structure`(既定 `kind`/`find` ── 書き出しの仲間として揃える)/ `launch-asset`(`play` の既定 `capture` は誤り。「アプリを開く」で録るのではない)/ `launch-asset-extension`(`launch-asset` 系 3 兄弟の隣で揃える)/ `open-office`(`page` の既定 `kind`。「外で開く」も入出力) |
 * | `danger` | `purge-orphan-assets`(`broom` の既定は `system`。**元に戻せない**掃除なので危険色を保つ ── 直す前の `app.css` 個別上書きと同じ意味) |
 *
 * ⚠ **`delete-entry` / `delete-selected` / `discard-*` はここに無い** ──
 * 絵(`trash`)の既定 tone が既に `danger` なので、上書きの必要が無い
 * (表に無い = 絵の既定のまま、が正しい読み方)。
 */
export const ACTION_TONES: Readonly<Record<string, IconTone>> = {
  'create-entry': 'create',
  'pick-create-kind': 'create',
  'attach-file': 'io',
  'export-entry-docx': 'io',
  'export-entry-pptx': 'io',
  'export-markdown': 'io',
  'export-markdown-folder': 'io',
  'export-structure': 'io',
  'launch-asset': 'io',
  'launch-asset-extension': 'io',
  'open-office': 'io',
  'purge-orphan-assets': 'danger',
};

/** 種別 → 図案(一覧のチップ)。⚠ 未知の archetype は `dot`。 */
export const ARCHETYPE_ICONS: Readonly<Record<string, IconName>> = {
  text: 'page',
  textlog: 'timeline',
  spreadsheet: 'grid',
  folder: 'folder',
  smart: 'folder-smart',
  stack: 'stack',
  appgroup: 'apps',
  attachment: 'clip',
  todo: 'check-box',
  form: 'form',
  /**
   * 🔴 **テンプレート**(#1054 段②)── 直す前は表に無く `dot` へ落ちていた
   * (`ARCHETYPE_ICONS[iconKey] ?? 'dot'`)。`snippet` の絵は #1054 段① で
   * 書体へ既に焼いてある(`symbols.ts`)── ここに登記していなかっただけ。
   */
  snippet: 'snippet',
};

/** 探し方のタブ → 図案(`browse.ts` が持っていた絵文字をここへ寄せた)。 */
export const BROWSE_ICONS: Readonly<Record<string, IconName>> = {
  filer: 'folder',
  launcher: 'apps',
  schedule: 'calendar',
  contacts: 'person',
  // 🔴 録ったもの(#683 段①)── 録る口(左下の「録音」)と同じ図案にする
  captures: 'mic',
  // 🔴 関係グラフ(#281 ①)── タイルと同じ図案
  graph: 'link',
  // 🔴 計った時間(#683 ①)── 「時間を計る」の口(`start-timer`)と同じ図案
  timers: 'timer',
  // 🔴 PC(#215 段①)── 「フォルダ」のタブ(`folder`)と取り違えない別の図案。
  //    ⚠ 2026-10-26(#300)に `computer` から `monitor` へ: PC のタイルが加わり、「自分のパソコンで動かす」(`computer`)と
  //    同じ絵が 2 枚並ぶのを避けた(左のタブの図案は画面に出していない)
  pc: 'monitor',
  // 🔴 手書き(#1448)── 「画像に描き込む」の口(`draw-on-image`)と同じ図案
  draw: 'palette',
  // 🔴 コマンドシェル(#274)── タイルと同じ図案
  shell: 'terminal',
};

/**
 * 図案の器(`data-pkc-icon` の span)を作る。
 * ⚠ 器は**必ず span** ── 大きさを決めている CSS がそこに当たっている。
 * ⚠ **名前も置く**(`data-pkc-symbol`)── 符号位置は目で読めないので、
 *   検査と smoke が「どの絵か」を言えるようにする(画面には出ない)。
 */
export function iconSpan(name: IconName): HTMLSpanElement {
  const span = document.createElement('span');
  span.setAttribute('data-pkc-icon', '');
  span.setAttribute('aria-hidden', 'true');
  setIcon(span, name);
  return span;
}

/**
 * 🔴 **メニューが開くボタンの小さな ▾**(#2177 段 0。標準書 §5)。⚠ 字の「▾」をボタンへ入れない ──
 *   `textContent` が名前でなくなる。アイコンの器(字を持たない)を末尾へ足す。寸法は CSS(`menu-caret`)。
 */
export function menuCaret(): HTMLSpanElement {
  const span = iconSpan('chevron-down');
  span.setAttribute('data-pkc-field', 'menu-caret');
  return span;
}

/**
 * 既に在る器の**名前**を差し替える。絵そのものは CSS の `::before` が出す。
 *
 * 🔴 **字を器に入れない**(2026-09-11、全量 smoke が 5 件落ちて判明)。
 *
 * ⚠ 1 稿目は符号位置の 1 文字を `span.textContent` へ入れていた ── 動きはするが、
 *   **ボタン丸ごとの `textContent` に目に見えない 1 文字が混ざる**。
 *   直す前は `<svg>` 要素だったので字を 1 つも持たず、**読み手はそれに頼っていた**:
 *   `toHaveText` で文言を比べる smoke が **4 本**、種別の一覧が **1 本**落ちた。
 * 🔑 だから**絵は CSS が出す**(`data-pkc-symbol` → `::before { content }`)──
 *   器の字は**空のまま**なので、読み手は 1 つも直さなくてよい
 *   (CLAUDE.md §10「器を替えても、読み取れる値を変えない」)。
 * ⚠ 規則は**焼いた書体と同じ script が作る**(`src/styles/icons.generated.css`)──
 *   符号位置を手で 2 か所に書かない(§7)。
 *
 * ⚠ **かつてここには「`textContent` で書くな」と書いてあった** ── 中身が `<svg>` 要素
 *   だった頃、`textContent` への代入は**子ごと消す**ので、一覧の行を作り直さずに種別だけ
 *   変えるとチップが**空になった**(`sidebar.ts` の patch 経路)。いまは属性 1 つなので
 *   その罠は無い ── **同じ理由で、字も入れない**。
 *
 * 🔴 **`data-pkc-tone` も一緒に立てる**(#1054 段①-2)── ここは**絵の既定値**
 *   (`PKC_SYMBOLS[name].tone`)。action に応じた上書きは `iconButton` が行う
 *   (`ACTION_TONES` を見よ)。⚠ `setIcon` を直に呼ぶ経路(チップ・タイル・
 *   ランチャー)は action を持たないので、ここで立てた既定のまま出る ──
 *   それで正しい(絵の意味がそのまま tone になる)。
 */
export function setIcon(span: Element, name: IconName): void {
  span.setAttribute('data-pkc-symbol', name);
  span.setAttribute('data-pkc-tone', PKC_SYMBOLS[name].tone);
}

/**
 * 🔴 **ボタンの絵を差し替えるときは、action の tone を保つ**(#1054 段①-2 の
 * 着地前レビューで判明)。
 *
 * ⚠ `setIcon` は**絵の既定 tone** を書く ── 作る種類を切り替える経路
 *   (`binder.ts` の `pick-create-kind`)がそれを直に呼んでいたので、種類を
 *   選ぶたびに「+ ノート」の絵が**作るの緑から無彩色へ**黙って戻っていた
 *   (種類の絵は全部 `kind`)。
 * 🔑 だから `iconButton` とボタンの絵を差し替える経路は**この 1 本**を通る
 *   (tone の上書きを 2 か所に書かない ── §7)。
 */
export function setActionIcon(span: Element, action: string, name: IconName): void {
  setIcon(span, name);
  const tone = ACTION_TONES[action];
  if (tone !== undefined) span.setAttribute('data-pkc-tone', tone);
}

/**
 * 🔴 **編集の出口 2 つの説明**(#716)。中央の帯(`detail.ts`)と追記欄(`append-box.ts`)の
 * 両方に同じ action のボタンが在り、字は「保存 / キャンセル」で揃えた ── 説明も
 * ここ 1 か所から引く(2 か所に書くと、片方だけ直る)。
 * ⚠ 文言は**起きること**で書く(user 指示 2026-08-21)。
 */
/**
 * 編集の「保存」ボタンの**見える字**(#2177 段 1。標準書 §6 ── どの幅でもアイコン + 2 字。保存は字を落とさない)。
 * 名前(`aria-label`)は `COMMIT_EDIT_NAME`。案内の文で「保存」を押すよう言うときもこの字で言う(画面に見える字)。
 */
export const COMMIT_EDIT_LABEL = '保存';
/** 「保存」の名前(読み上げ・操作を探す・ショートカットキーの一覧と同じ「保存」)。 */
export const COMMIT_EDIT_NAME = '編集を保存する';
/** 「編集をやめる」(アイコンだけ ── 名前と説明で言う)。 */
export const CANCEL_EDIT_NAME = '編集をやめる';
export const COMMIT_EDIT_HINT = '本文を保存して編集を終えます';
export const CANCEL_EDIT_HINT = '変更を捨てて編集を終えます';

/**
 * 図案つきボタンを作る。⚠ **中身の構造を 1 か所に固定する** ── ばらばらに組むと
 * 「このボタンだけ高さが違う」が生まれる(それが user 指摘の中身)。
 * ⚠ **引数の並びを変えない**(`docs-parity` が「文言は第 2 引数」で突合している)。
 *
 * 🔑 **ボタン丸ごとの `textContent` は、文言そのものである**(#770 段①、2026-09-11)。
 * ⚠ 図案を書体にしたとき、1 稿目は器へ字を入れたので**目に見えない 1 文字**が
 *   前に付いた ── 全量 smoke が 5 件落ちて分かった。いまは絵を CSS が出すので
 *   **SVG だった頃と同じ形**に戻してある(`tests/adapter/icons.test.ts` が等値で留める)。
 *
 * 🔴 **tone は `action` で上書きする**(#1054 段①-2)── `iconSpan` が既に絵の既定
 *   tone を立てているので、`ACTION_TONES[action]` が在るときだけ上書きする
 *   (鍵は `iconKey` ではなく `action` ── `create-entry` は `iconKey` が
 *   `archetype:${種類}` に変わっても常に「作る」の色にしたいので)。
 */
export function iconButton(
  action: string,
  label: string,
  iconKey: string | null = action,
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('data-pkc-action', action);
  // ⚠ `archetype:<種別>` は種別の表から引く(分割ボタンが使う)── 表を 2 つ持たない
  // 🔴 `null` は「この面は字だけにする」(#1029 段 D-2。右の列の操作)── 図案を引かない。
  //   ⚠ 空文字や `'none'` にしない(`ACTION_ICONS` の鍵に化けて、登記に無い鍵として
  //   全数検査に拾われる)。`undefined` も使わない(既定値が `action` に戻る)。
  const name =
    iconKey === null
      ? undefined
      : iconKey.startsWith('archetype:')
        ? (ARCHETYPE_ICONS[iconKey.slice('archetype:'.length)] ?? 'dot')
        : ACTION_ICONS[iconKey];
  // ⚠ 図案の無い action もある(強制解放など)── そこは器ごと出さない
  if (name !== undefined) {
    const span = iconSpan(name);
    setActionIcon(span, action, name);
    btn.append(span);
  }
  const text = document.createElement('span');
  text.setAttribute('data-pkc-field', 'label');
  text.textContent = label;
  btn.append(text);
  return btn;
}

/**
 * 🔴 **ボタンの型の印**(#722 P2-10 → #1982 段 1 で 4 型へ。user 裁定 2026-11-19)。
 *
 * 型は `data-pkc-variant` の**値 1 つ**で決める(標準 = 属性なし):
 *   `primary`(主。テーマの `--accent` 地)/ 標準 / `ghost`(枠も地も無い)/
 *   `danger`(消える操作。赤)。
 *
 * 🔑 主は 1 画面に 1 つ。⚠ 増やすと段が消える(全部が主なら主は無い)ので、
 *   `tests/adapter/primary-action.test.ts` が**面ごとに 1 個以下**を全数で見る。
 * ⚠ 旧い「色ではなく濃さ / `--accent` は使わない」は #1982 で**改めた**:主は
 *   アクセント色を使う。現在地・選択は色ではなく**形**で示す(段 2)ので、
 *   「緑 / 青の意味が重なる」問題は形の側で解く。
 * ⚠ 印を付けるのは**この節の関数だけ** ── 属性を直に書くと、上の全数検査が数え落とす
 *   (`tests/repo-hygiene.test.ts` が直書きを止める)。
 */
export const VARIANT_ATTR = 'data-pkc-variant';

export type ButtonVariant = 'primary' | 'ghost' | 'danger';

/** 型の印を付ける。⚠ 返り値を使わなくてよい(その場で印が付く)。 */
export function markVariant(btn: HTMLButtonElement, v: ButtonVariant): HTMLButtonElement {
  btn.setAttribute(VARIANT_ATTR, v);
  return btn;
}

/** 主の操作にする。⚠ 返り値を使わなくてよい(その場で印が付く)。 */
export function markPrimary(btn: HTMLButtonElement): HTMLButtonElement {
  return setPrimary(btn, true);
}

/**
 * 🔴 **均一な正方形タイルにする**(#1054 段②)。⚠ `data-pkc-tile`(アプリの一覧
 * タイル並べ替え、`long-press.ts` の `LONG_PRESS_TILE`。値に lid を持つ)とは
 * **別の属性**にする ── 同じ名前だと、長押しが「並べ替えモード」に化ける
 * (`row.getAttribute('data-pkc-tile')` は空文字も `null` でないので当たってしまう)。
 * ⚠ CSS(`app.css` の `[data-pkc-bar-tile]`)と長押し(`long-press.ts` の
 * `LONG_PRESS_BAR_TILE`)がこの属性名を読む ── 3 か所で綴りを変えない。
 */
export const BAR_TILE_ATTR = 'data-pkc-bar-tile';

/** その場でタイルの印を付ける。⚠ 返り値を使わなくてよい。 */
export function markBarTile(btn: HTMLButtonElement): HTMLButtonElement {
  btn.setAttribute(BAR_TILE_ATTR, '');
  return btn;
}

/**
 * 🔴 **図案だけのボタンの印**(#1982 ①の見直し)。字のあるボタンは薄い地と枠を持つが、
 * **字が無く図案だけのボタン**は静止の地も枠も持たない(hover だけ薄い地。`app.css` の
 * `button[data-pkc-icon-only]`)。⚠ 型(`data-pkc-variant`)とは**別の軸**: どの型でも効く。
 * ⚠ 図案だけのボタンを手で組むときは**この関数で印を付ける**(`iconSpan` だけを append して
 *   印を忘れると、字のあるボタンと同じ地と枠が出る)。`iconButton` は常に字を持つので付けない。
 */
export const ICON_ONLY_ATTR = 'data-pkc-icon-only';

/** 図案だけのボタンの印を付ける。⚠ 返り値を使わなくてよい。 */
export function markIconOnly(btn: HTMLButtonElement): HTMLButtonElement {
  btn.setAttribute(ICON_ONLY_ATTR, '');
  return btn;
}

/**
 * 主の印を**付け外し**する(状態で変わる面はこちらを使う)。
 *
 * 🔴 **押しても何も起きないボタンを、いちばん濃くしない**(着地前レビュー・動線 1、
 * 2026-09-06)。⚠ 「+ ノート」は `CREATE_ENTRY` が `phase !== 'ready'` を
 * **黙って捨てる**(`slices/entries.ts` の `CREATE_ENTRY`)ので、**編集中は押しても
 * 1 ドットも動かない** ── そこを画面でいちばん濃くすると、
 * 「濃い = 次に押す物」と教えた直後に嘘をつくことになる。
 * ⚠ **押した結果は変えていない**(黙って捨てるのは前からの穴で、別に起票した)──
 *   ここで直すのは**見え方**だけである。
 */
export function setPrimary(btn: HTMLElement, on: boolean): HTMLButtonElement {
  if (on) btn.setAttribute(VARIANT_ATTR, 'primary');
  else if (btn.getAttribute(VARIANT_ATTR) === 'primary') btn.removeAttribute(VARIANT_ATTR);
  return btn as HTMLButtonElement;
}
