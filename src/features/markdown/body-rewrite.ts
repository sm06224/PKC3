/**
 * 🔴 **本文の構造化書換を 1 本にする**(#276 / #277)。
 *
 * ## なぜ 1 本にするか
 *
 * frontmatter の鍵を書く(カレンダーの日付 / todo の状態)のも、チェックの印を
 * 付け外しするのも、**「読む → 原文を splice → 書く」**という同じ手順である。
 * ⚠ 経路を分けると、直列 queue・唯一の抽出経路・未達 commit との合流という
 *   **書込の作法が 2 つに割れる**(CLAUDE.md §7)。実際 2026-08-19 の 1 日で
 *   同じ形の要求が 3 つ(状態 / 日付 / チェック)出た。
 *
 * 🔑 **pure module**。ここは「どう書き換えるか」だけを決め、いつ・誰が書くかは
 *   effect 層が持つ。⚠ 純関数なので unit で全部試せる。
 */
import {
  frontmatterLineCount,
  frontmatterProblem,
  parseFrontmatter,
  removeNestedVar,
  spliceFrontmatterKeys,
  type FrontmatterValue,
} from './frontmatter';
import { formatLineDate, insertionForLineDate, readLineDate } from '../schedule/line-date';
import { isScheduleDate } from '../schedule/schedule-date';
import { scheduleInsertAt } from '../schedule/carry-over';
import { withScheduleDate } from '../schedule/schedule-when';
import type { RepeatUnit } from '../schedule/repeat';
import { removeInsertedLines } from './append-target';
import { applyChapterRestore, applyChapterSplit } from './chapter-split';
import { detectEol } from './line-eol';
import { fixSpeakers } from '../capture/speakers';
import { transcriptLinesOf } from '../capture/contact-sheet-layout';
import { replaceColorSpan } from './color-code';
import {
  addPlace,
  addPlaceImage,
  addPlaceEntry,
  addPlaceTemplate,
  setPlaceRect,
  connectPlaces,
  fenceMask,
  groupPlaces,
  insideFence,
  movePlace,
  movePlaces,
  raisePlace,
  lowerPlace,
  removePlace,
  removePlaceLine,
  resizePlace,
  setPlaceShape,
  setPlaceStyle,
  setPlaceText,
  ungroupPlace,
} from './place-notation';
import type { PlaceStyle } from './place-color';
import { writeImageAttrs, type ImageAlign } from './image-attrs';
import type { PlaceRectValue } from './place-rect';
import type { PlaceShape } from './place-shape';
import type { PlaceTemplateId } from './place-template';
import { readTagSlots, sameTag, withTagResult } from '../flavor/tags';
import { bodyTags } from '../flavor/entry-tags';
import { tagsMetaKey } from '../flavor/tag-words';
import { attachmentFileName } from '../flavor/attachment-flavor';
import { acceptsExternalImage, rewriteAdopted } from '../asset/inline-url-adopt';
import { DELIMITER, csvEscapeField, parseCsv, type CsvPositions } from './csv-table';
import { isFormula, shiftFormulaRefs } from './csv-formula';
import { parseRenderableFence } from './markdown-render';
import { containerAtLine, quoteLead, quotePrefix, splitLines } from './source-blocks';
import { TASK_LINE } from './task-line';
import { hiddenTaskMask } from './task-hidden';
import { cutLines, insertLines, moveLines, type InsertAnchor, type MoveLines } from './line-move';
import { gfmCellText } from './html-to-markdown';
import { planFormRow, type FormColumn } from './form-table';
import { removeWidgetStateBlock, upsertWidgetStateBlock } from './widget-state-block';
import {
  convertTable,
  fencesBelowFrontmatter,
  mdCellGate,
  mdCellSpan,
  mdCellSpanAt,
  mdTableAt,
  mdTableShape,
  tableAt,
  tableConvertRefusal,
  type TableFormat,
} from './table-convert';

/** 何をするか。⚠ **やり直せる形で持つ**(未達 commit との合流に要る)。 */
export type BodyRewrite =
  | {
      /**
       * 🔴 **タグを 1 つ足す / 外す**(#402 ①)。
       *
       * > user の物語: フォルダで 12 件選んだ。全部に `#請求済` を付けたい。
       *
       * ⚠ **本文を読んでから書く**必要があるので、面が自分で組まずにここへ寄せる
       *   ── 書込は `REQUEST_BODY_REWRITE` の 1 本を通る(§7)。
       * 🔴 **双方向**(user 指示 2026-08-23)── `add` があるなら `remove` も要る。
       *   付けるだけだと、12 件に間違えて付けたものを 12 回開いて消すことになる。
       */
      kind: 'tag';
      /**
       * 🔴 **並びで受ける**(#637。着地前の動線レビューで判明)。
       *
       * ⚠ 直す前は `tag: string` で、`#買い物 #家事` は **2 回に分けて撃って**いた。
       *   書き込みは正しく届くが、**知らせが 1 通ずつ出て後の 1 通が前を塗り潰す**
       *   ── 12 件に「請求」が付いたのに、画面に残るのは
       *   「0 件に付けました / 12 件は既に付いていました」(= 2 つ目のタグの話)だった。
       * 🔑 **1 回の頼みは 1 回で答える** ── 並びをここまで運べば、
       *   読み書きも 1 往復で済み、知らせも 1 通で全部を語れる(§7)。
       */
      tags: readonly string[];
      mode: 'add' | 'remove';
    }
  | {
      /**
       * 🔴 **本文中のタグを frontmatter の `body-tags:` へ集約する**(#550。保存時に自動で 1 回)。
       *
       * > user の字: 「frontmatter は本文中に打たれたタグを保存時に重複排除して集約する
       * > インボディタグ(自動集約)と文書タグ(frontmatter に直接設定)に分け」
       *
       * ⚠ 書く先は `body-tags:` だけ。手で書く文書タグ `tags:` には触れない(`isTagKey` の外の key
       *   なので、旧ビルドも未知キーとして残すだけで、`tags:` とは混ざらない)。
       * ⚠ 集約が今と同じなら本文を 1 字も変えない。0 件ならキーを消す(無ければ何もしない)。
       */
      kind: 'body-tags-sync';
    }
  | {
      /**
       * 🔴 **追記を取り消す**(#395 段①。user 指示 2026-08-23
       * 「**片道の操作を作らない**」)。
       *
       * ⚠ **行番号を持たない** ── 追記のあとに別の窓が上へ足していれば番号はずれる。
       *   持つのは**足した行そのもの**で、それが在る所だけを消す
       *   (`removeInsertedLines`)。
       * ⚠ 見つからなければ `applyBodyRewrite` が `null` を返す = **断る**
       *   ── 「取り消したつもりで別の行が消えた」を作らない。
       */
      kind: 'undo-append';
      lines: readonly string[];
      /** 足した位置(行、0 起点)。⚠ 在ればそこを先に見る(#1087)。無ければ従来どおり後ろの一致。 */
      at?: number;
    }
  | {
      /**
       * 🔴 **入力欄の値を先頭の設定欄の `vars.<項目名>` へ書く**(#1456)。
       *
       * ⚠ `frontmatter` の鍵書きでは足りない ── 空にした項目は、平らな行を消すだけでなく、手書きの入れ子 `vars:` の
       *   同じ名前の行も消す(消さないと、空にしたのに値が戻って見える)。
       */
      kind: 'form-vars';
      values: Readonly<Record<string, FrontmatterValue | undefined>>;
    }
  | {
      /**
       * 🔴 **入力欄の値を表の行へ書く / 行を追加する**(#1456)。
       *
       * > user の物語:入力欄に打った日報を、押した 1 回で ` ```csv name=日報一覧 ` の表の末尾に足したい
       * > (または N 行目を書き換えたい)。
       *
       * ⚠ 範囲も升の書き方も `form-table.ts` が原文から引く(その行だけ。別の表・別の行は 1 バイトも動かない)。
       *   断る理由は binder が同じ関数で先に言う ── ここへ来て断られる(`null`)のは、押した後に本文が動いた回だけ。
       */
      kind: 'form-row';
      table: string;
      mode: 'add' | 'update';
      /** 更新のとき、データ行の番号(1 始まり)。 */
      row?: number;
      /** 更新のとき、押した時点のその行の升(`csv-cell` の `openLine` と同じ型。食い違えば断る)。 */
      openRow?: readonly string[];
      fields: readonly FormColumn[];
      /** 項目名 → 値。 */
      cells: Readonly<Record<string, string>>;
    }
  | {
      kind: 'frontmatter';
      /** ⚠ `undefined` はその鍵を**消す**(`spliceFrontmatterKeys` の作法)。 */
      keys: Record<string, FrontmatterValue | undefined>;
    }
  | {
      /**
       * 🔴 **ノート 1 件の予定の日付を書き換える**(前書きの `date:`。台帳 #1852 / 依頼 192 / 284)。
       * 書かれている時刻(`date: 2026-10-20 14:00`)は残す ── `time` を渡すと時刻も替える(`null` = 外す)。
       * `date: null` は日付ごと外す(`date:` の行が消える)。
       */
      kind: 'entry-date';
      date: string | null;
      time?: string | null;
      /** 🔴 前書きの `date:` に書く生の値(「元に戻す」── 期間・繰り返し・終日をそのまま戻す)。`date` が `null` なら無視。 */
      raw?: string;
    }
  | {
      /**
       * 🔴 **チェックリストを丸ごと「完了」/「未完了」へそろえる**(#1173)。
       *
       * > user の物語: 旅行の持ち物リストを、出発のたびに全部「未完了」へ戻したい。
       * > 15 回押すのではなく、1 回で戻したい。
       *
       * ⚠ `lines` は**原文の行番号**(0 始まり。`task` と同じ座標系)の並びで、
       *   面が「そのリストの印の行」を全部運んでくる(入れ子の項目も含む)。
       * ⚠ **繰り返しの規則の行は触らない**(`task` の注記のとおり、規則の印を押すと
       *   「この繰り返しは終わり」の意味になり、以後の回が全部消える)── 数だけ返す
       *   (`applyTaskRun` の `skipped.repeat`)ので、知らせは呼び側が言う。
       * ⚠ **印の 1 文字だけ**を書き換える(`task` と同じ作法)。
       * 🔑 履歴には**積む**(効果層が `checkpoint: true` を渡す)── 一度に何件も動くので、
       *   間違えたら版から戻せることが「元に戻す」の代わりになる。
       */
      kind: 'task-run';
      lines: readonly number[];
      /**
       * 🔴 **押した時点の各行の中身**(`lines` と同じ並び。#1087)。⚠ 行番号だけだと、別の窓が上へ 1 行足していれば
       *   **押していない項目**が動く。disk 側の同じ行と byte 一致しない行は、**数えて飛ばす**(`skipped.invalid`)。
       *   長さが `lines` と違えば全部飛ばす(運び忘れは断る側に倒れる)。
       */
      openLines: readonly string[];
      to: 'done' | 'open';
    }
  | {
      /** チェックの印を反転する。`line` は**原文の行番号**(0 始まり)。 */
      kind: 'task';
      line: number;
      /**
       * 🔴 **押した時点のその行の中身**(#1087)。⚠ 行番号だけだと、別の窓が上へ 1 行足していれば
       *   **押していない項目**が切り替わる(留めた枠・予定の札は表示が古いまま残る)。disk 側の同じ行と
       *   byte 一致しなければ書かない(`place-move` の `openLine` と同じ作法)。
       */
      openLine: string;
    }
  | {
      /**
       * 🔴 **本文の `` `#3b82f6` `` の色コードを 1 つ書き換える**(#1224。Gemini 裁定 2026-10-01 Q2 = B)。
       *
       * > user の物語:色の見本を押して、違う色を選んだ。**そのコードの字だけ**が変わる。
       *
       * ⚠ **行の途中の 1 つの字**を書き換える(これまでは行ごと / 印の 1 文字 / 日付の範囲)。だから
       *   **何行目の何番目か**で指す ── `line` は**原文の行番号**(0 始まり。`task` と同じ座標系)、
       *   `nth` は**その行の何番目の色コードか**(0 始まり)。数え方は `color-code.ts` の
       *   `colorSpansOfLine` の 1 本(描く側と同じ。§7)。
       * ⚠ `from` は**押した時点の字** ── disk 側の同じ所と byte 一致しなければ書かない
       *   (別の窓の書込で行がずれた形。当てずっぽうで別の色を書き換えない)。
       * ⚠ `from` も `to` も **6 桁小文字(`#rrggbb`)** ── 3 桁・大文字・8 桁は**書いた綴りを
       *   変えない**ので書き換えない(見本だけ出る)。
       * ⚠ コード囲み(```)の中は数えない(インラインコードではない)。
       */
      kind: 'color';
      line: number;
      nth: number;
      from: string;
      to: string;
    }
  | {
      /**
       * 🔴 **板の塊を動かす**(#283 P4-b)── `.pkc-place` の format 開き行の
       * x= / y= だけを書き換える。
       *
       * ⚠ `line` は**原文の行番号**(0 始まり。描画が焼く `data-pkc-source-line` +
       *   frontmatter ぶん ── `task` と同じ座標系)。掴んだ時点の**開き行そのもの**を
       *   添え、disk 側で byte 一致しなければ書かない(`undo-append` の
       *   「足した行そのものを持つ」と同じ作法)。規則の実体は `place-notation.ts`(pure)。
       */
      kind: 'place-move';
      line: number;
      openLine: string;
      x: number;
      y: number;
    }
  | {
      /**
       * 🔴 **グループの全員を一度に動かす**(#530 段⑤b)── 全員の x= / y= を **1 回の書込**で書く。
       * ⚠ 1 枚でも開き行が byte 一致しなければ**1 枚も書かない**(途中で一部だけ動いた状態を作らない)。
       * 各件の意味と門は `place-move` と同じ(`place-notation.ts` の `movePlaces`)。
       */
      kind: 'place-move-group';
      moves: ReadonlyArray<{ line: number; openLine: string; x: number; y: number }>;
    }
  | {
      /**
       * 🔴 **付箋をグループにする**(#530 段⑤b)── 渡した付箋に同じ `group=グループN` を書く
       * (名前は書く時点の本文から数える ── `groupPlaces`)。2 枚未満・1 枚でも門が外れたら断る。
       */
      kind: 'place-group';
      members: ReadonlyArray<{ line: number; openLine: string }>;
    }
  | {
      /**
       * 🔴 **グループを解く**(#530 段⑤b)── 渡した付箋の**グループの全員**の `group=` を消す
       * (位置は動かさない)。`line` / `openLine` の意味と門は `place-move` と同じ。
       */
      kind: 'place-ungroup';
      line: number;
      openLine: string;
    }
  | {
      /**
       * 🔴 **板の塊の大きさを変える**(#676)── 開き行の w= / h= だけ。
       * `line` / `openLine` の意味と門は `place-move` と同じ(`place-notation.ts` の 1 本)。
       */
      kind: 'place-size';
      line: number;
      openLine: string;
      w: number;
      h: number;
    }
  | {
      /**
       * 🔴 **板の塊を消す**(#676。user 指示 2026-08-23「片道の操作を作らない」──
       * 置けるなら消せる)。開き行から閉じの `:::` までと隣の空行 1 本が消える。
       * ⚠ 閉じていない塊は `applyBodyRewrite` が `null` = 断る(末尾まで消さない)。
       */
      kind: 'place-remove';
      line: number;
      openLine: string;
    }
  | {
      /**
       * 🔴 **板を前へ出す**(#676 段②)── 他の板の z= の最大 + 1 を開き行の z= に書く。
       * 「後ろへ送る」は次の `place-lower`(依頼 118-1)。
       */
      kind: 'place-raise';
      line: number;
      openLine: string;
    }
  | {
      /**
       * 🔴 **板を後ろへ送る**(依頼 118-1)── 他の板より後ろ(下)へ回す。z=0 の板が居るときは、他の板の開き行の z= を
       * 1 つずつ上げる(順番は保つ)。門は `place-raise` と同じ(`place-notation.ts` の 1 本)。
       */
      kind: 'place-lower';
      line: number;
      openLine: string;
    }
  | {
      /**
       * 🔴 **板の形を変える**(#530 案 A)── 開き行の `shape=` だけ。
       * `line` / `openLine` の意味と門は `place-move` と同じ(`place-notation.ts` の 1 本)。
       * ⚠ 綴りは `PlaceShape` に閉じている ── 知らない字は型で入らない。
       */
      kind: 'place-shape';
      line: number;
      openLine: string;
      shape: PlaceShape;
    }
  | {
      /**
       * 🔴 **付箋の色(`fill=` / `stroke=`)・線の色と太さ(`stroke=` / `width=`)を書く**
       * (#530 段④)── 開き行の札だけ。`null` の札は**消す**(置けるなら外せる)。
       * `line` / `openLine` の意味と門は `place-move` と同じ(`place-notation.ts` の 1 本)。
       * ⚠ 受ける開き行は付箋と線の**両方** ── 渡した行の種類が持てない札は書かない。
       */
      kind: 'place-style';
      line: number;
      openLine: string;
      style: PlaceStyle;
    }
  | {
      /**
       * 🔴 **板どうしを線で繋ぐ**(#530 段③d)── 掴んで引いた結果。
       * ⚠ **本文が増える**(名前の無い板には `#板1` が足される)ので、
       *   門は移動と同じだけ持つ ── 判定は `place-notation.ts` の 1 本。
       */
      kind: 'place-connect';
      from: { line: number; openLine: string };
      to: { line: number; openLine: string };
      fromAnchor: string | null;
      toAnchor: string | null;
    }
  | {
      /**
       * 🔴 **線の塊を消す**(#530 段③d。掴んで引いた線を外す ── 片道の操作を作らない)。
       * `line` / `openLine` の意味と門は `place-remove` と同じ。違うのは**受ける開き行が線**
       * であることだけ(板の行を渡しても消えない)── 判定は `place-notation.ts` の 1 本。
       */
      kind: 'place-line-remove';
      line: number;
      openLine: string;
    }
  | {
      /**
       * 🔴 **板の塊を 1 つ足す**(#676)── 本文の末尾に空の塊を書く。
       * ⚠ **行番号を持たない**(足す先は常に末尾。別の窓が上へ足していてもずれない)。
       */
      kind: 'place-add';
      x: number;
      y: number;
      /**
       * 🔴 **テンプレートから置く**(#529 W4)── 無ければ空の付箋 1 枚(これまでと同じ)。
       * 置くのは既存の記法の枠(と線)で、(x, y) が左上になる。
       */
      template?: PlaceTemplateId;
      /**
       * 🔴 **ほかのノートを置く**(#1662 2)── 置くノートの lid。付箋 1 枚(`entry=`)を (x, y) に書く。
       * `template` と一緒には渡さない(どちらか)。
       */
      entry?: string;
      /**
       * 🔴 **焼いた絵(手書き)を置く**(v4.0 Phase 2 / PR-10)── 添付の key と付箋の大きさ。
       * `template` / `entry` と一緒には渡さない。
       */
      image?: { asset: string; w: number; h: number };
    }
  | {
      /**
       * 🔴 **ふつうの付箋の中の字を書き換える**(#1662 1)── 開き行と閉じの間だけを書く。
       * `line` / `openLine` の意味と門は `place-move` と同じ。**`before`** = 欄を開いた時点の付箋の中身
       * (disk 側が違えば書かない ── 別の窓が先に直した字を黙って上書きしない)。
       */
      kind: 'place-text';
      line: number;
      openLine: string;
      before: string;
      text: string;
    }
  | {
      /**
       * 🔴 **位置と大きさを数で入れる**(#529 W2「位置と大きさ…」)── 開き行の x= y= w= h= のうち
       * **渡した札だけ**を一度に書く。`line` / `openLine` の意味と門は `place-move` と同じ。
       */
      kind: 'place-rect';
      line: number;
      openLine: string;
      rect: PlaceRectValue;
    }
  | {
      /**
       * 🔴 **表のセルを 1 つ書き換える**(#418 段①)。
       *
       * > user の物語: 「表」を作って A1 に「品名」と打ちたい。押したら
       * > **CSV の原文**が出て、どのカンマが A1 かを目で数えることになっていた。
       *
       * ⚠ `line` は**原文の行番号**(0 始まり)、`col` はその行の中の**何番目のセルか**。
       * 🔑 **書き換えるのはそのセルの範囲だけ** ── 行を組み直すと
       *   `"a"` が `a` になるなど、**触っていないセルの字が黙って変わる**
       *   (`kind: 'task'` が「印の 1 文字だけ」を書き換えるのと同じ作法)。
       * 🔴 **双方向**(user 指示 2026-08-23)── 空の字を渡せば**セルを空にできる**。
       *   打てるだけだと、間違えて打った字を原文まで開かないと戻せない。
       */
      kind: 'csv-cell';
      line: number;
      /** 🔴 **升を開いた時点のその行の中身**(#1087)。disk 側と byte 一致しなければ書かない(`task` と同じ)。 */
      openLine: string;
      col: number;
      value: string;
    }
  | {
      /**
       * 🔴 **表の行・列を追加する / 消す**(#418 段①)。
       *
       * 🔑 **打てるだけでは動線が元に戻る** ── 5 列で足りなくなった瞬間に
       *   CSV の原文へ帰ることになる。⚠ そして user 指示 2026-08-23
       *   「**片道の操作を作らない**」に従い、足せるなら**消せる**。
       * ⚠ `line` / `col` は**押した所**(行を追加するならその行の下、列を追加するならその列の右)。
       * ⚠ **最後の 1 行 / 1 列は消さない** ── 消すと表そのものが消えて、
       *   user は CSV の原文に放り出される(戻す口が無くなる)。
       */
      kind: 'csv-shape';
      line: number;
      /** 🔴 **押した時点のその行の中身**(#1087)。disk 側と byte 一致しなければ書かない(`csv-cell` と同じ)。 */
      openLine: string;
      col: number;
      what: 'row' | 'col';
      mode: 'add' | 'remove';
    }
  | {
      /**
       * 🔴 **その行の日付を書き換える**(user 指示 2026-08-23「**なんで双方向に
       * する発想がでねぇんだよ**」)。
       *
       * ⚠ 1 稿目の設計は「予定は本文に書く。**面はそれを映すだけ**」だったが、
       *   **面から書けなくする理由がどこにも無かった** ── しかも同じ面の
       *   **チェックの印は既に本文へ書いている**(`kind: 'task'`)。
       *   日付だけ読み取り専用にする理屈は無い。
       * 🔑 正本が本文であるとは「**面が別のデータを持たない**」ということであって、
       *   「面が書かない」ということではない。
       *
       * ⚠ `date: null` は**日付を外す**(「日付なし」へ落とす)。
       */
      kind: 'line-date';
      line: number;
      /** 🔴 **掴んだ / 押した時点のその行の中身**(#1087)。disk 側と byte 一致しなければ書かない(`task` と同じ)。 */
      openLine: string;
      /**
       * ⚠ `null` は**日付を外す**。
       * 🔴 **省くと「その行に書かれている日付をそのまま保つ」**(#855 段 0 の 3 つ目、
       *   2026-09-13)── 刻みだけ付け替えるための形である。
       * ⚠ このとき `time` / `until` も**書かれているものを保つ**(渡しても無視する)
       *   ── 「刻みを変える」以外のことを、頼まれていないのにしない。
       * ⚠ 日付が 1 つも書かれていない行では**何もしない**(繰り返しは開始日が要る)。
       */
      date?: string | null;
      /** ⚠ `date` が `null` なら無視される。⚠ `until` が在るときも無視される(期間に時刻は無い)。 */
      time?: string | null;
      /**
       * 🔴 **期間の終わり**(#344 段①)。単日にするなら渡さないか `null`。
       * ⚠ `date` が `null`(= 日付を外す)なら無視される。
       */
      until?: string | null;
      /**
       * 🔴 **時刻の終わり**(#855 段 B-1)。⚠ **渡さなければ従来どおり**(始まりが動かなければ保つ / 動けば外す)。
       * 渡して `null` なら外す。⚠ `time` が無い・期間のときは書かれない(`formatLineDate` の規則)。
       */
      timeEnd?: string | null;
      /**
       * 🔴 **終日**(台帳 #344 の残り)。⚠ 渡さなければ書かれている `終日` を保つ。日付を付け直す(外した予定を戻す)枝でも書く。
       */
      allDay?: boolean;
      /**
       * 🔴 **刻み**(#344 段②)。⚠ **渡さなければ元の刻みを保つ** ── 日付だけ
       *   動かしたつもりで `毎週` が黙って消えたら、それは user が頼んでいない変更である。
       *   はっきり `null` を渡したときだけ外す。
       */
      repeat?: RepeatUnit | null;
    }
  | {
      /**
       * 🔴 **繰り返しの「その回」を、本文の実体の行にする**(#344 段②)。
       *
       * ⚠ 規則の行(`- [ ] ゴミ出し @2026-08-31 毎週`)の印は**押さない** ──
       *   押すと「この繰り返しは終わり」の意味になり、**以後の回が全部消える**。
       * 🔑 代わりに**その日ぶんの行を 1 本増やす**(`- [x] ゴミ出し @2026-09-07`)。
       *   ⚠ こうすると例外日の記法が要らない ── 実体の行が在る日は、
       *   束ねる側が**その日を飛ばす**(`materializedDates`)。
       * ⚠ そして**外せる**:増えた行は普通のチェック項目なので、
       *   もう一度押せば印が外れる(片道の操作を作らない ── user 指示 2026-08-23)。
       */
      kind: 'repeat-done';
      line: number;
      /** 🔴 **押した時点の規則の行の中身**(#1087)。disk 側と byte 一致しなければ書かない(`task` と同じ)。 */
      openLine: string;
      /** どの回か(`YYYY-MM-DD`)。⚠ 規則の行の日付ではない。 */
      date: string;
    }
  | {
      /**
       * 🔴 **繰り返しの「その回だけ」を、別の日へ動かす**(#855 決4。
       * user 裁定 2026-09-13「1 回か全部か選択する(Outlook 模倣で OK)」)。
       *
       * ⚠ すぐ上の `repeat-done` と**兄弟**である ── どちらも
       *   「規則の行は触らず、その回ぶんの行を 1 本増やす」。違いは 2 つだけ:
       *   ① 増える行の日付が**落とした日**(その回の日ではない)
       *   ② **`振替<元の回の日>`** が付く(= 元の日は規則から出さない)
       * 🔑 だから**印は押さない**(済ませたのではなく、動かしただけである)。
       *
       * ⚠ **「全部ずらす」はこの kind ではない** ── あちらは規則の行の日付を
       *   書き換えるだけなので、既存の `kind: 'line-date'` で足りる
       *   (新しい口を作らない ── CLAUDE.md §7)。
       */
      kind: 'repeat-move';
      /** 規則の行。 */
      line: number;
      /** 🔴 **掴んだ時点の規則の行の中身**(#1087)。disk 側と byte 一致しなければ書かない(`task` と同じ)。 */
      openLine: string;
      /** どの回を動かすか(`YYYY-MM-DD`)。⚠ 規則の行の日付ではない。 */
      from: string;
      /** どこへ動かすか(`YYYY-MM-DD`)。 */
      to: string;
      /**
       * 🔴 **その回の時刻**(#855 段 B-1)。⚠ 渡さなければ規則の時刻と幅を持ち越す。
       * 渡したら `timeEnd` も**その回の幅として**書く(省けば幅なし)。
       */
      time?: string;
      timeEnd?: string | null;
    }
  | {
      /**
       * 🔴 **外部の画像を手元の添付へ差し替える**(#264 段①)。
       *
       * ⚠ **行番号を持たない** ── 取りに行っている間に別の窓が行を追加していれば
       *   番号はずれる。持つのは **`url → asset:<key>` の対応**で、
       *   `link-scan` が**いま disk に在る本文**から同じ宛先を探して当てる。
       * 🔴 **当てるのは画像だけ**(`acceptsExternalImage`)── 同じ URL を
       *   `[記事](https://…)` とリンクでも書いていたら、そちらは**触らない**
       *   (押していないのに、リンクが添付のダウンロード導線に化ける)。
       * ⚠ 1 件も当たらなければ `null` = **断る**(effect が「本文が変わっている」と言う)。
       */
      kind: 'adopt-images';
      /** ⚠ `Map` ではなく素の record ── event に載るので、比べやすい形にする。 */
      adopted: Readonly<Record<string, string>>;
    }
  | {
      /**
       * 🔴 **行の並びを差し込む**(#684 段②)── 一覧の行を本文へ落とすとリンクになる。
       * ⚠ `toBefore` は**生の body の行番号**(0 始まり。この行の前へ入れる。行数で末尾)。
       *   fence / `:::` の中・frontmatter へは `applyBodyRewrite` が `null` = 断る。
       *   規則の実体は `line-move.ts`(pure)。
       */
      kind: 'insert-lines';
      toBefore: number;
      lines: readonly string[];
      /**
       * 🔴 **落とした時の目印**(#684 段④)── `line` 行目が `text` のままでなければ書かない。
       * ⚠ 差し込みだけが錨を持っていなかった(兄弟は全部 byte 一致を検める)。
       *   段④ は落としてから書くまで待つので、番号だけでは別の行を指す。
       * 🔴 **必須**(#1087)── 段② の一覧の行も、落としてから書くまでに別の窓が行を足せる。
       *   `null` は**別のノートへ持っていった塊を行き先の末尾へ入れた ack**だけ(落とした所が無い)。
       */
      anchor: InsertAnchor | null;
      /**
       * 🔴 **取り込みの回の印**(#684 段④)── 同じ印で入れた行は「元に戻す」1 回で
       *   まとめて消える(3 枚まとめて落とした写真は 1 手で戻る)。
       * ⚠ `applyBodyRewrite` は読まない ── 読むのは ack を受ける reducer
       *   (`BODY_REWRITTEN` が `lastAppend` を継ぐ)。⚠ 省略 = 単独の 1 手。
       */
      batch?: string;
    }
  | {
      /**
       * 🔴 **本文の塊を切り取る**(#684 段③ ── 別のノートへ持っていく「元の側」)。
       *
       * ⚠ **単独では撃たない** ── 行き先へ入ったことを確かめてから、同じ 1 op の中で
       *   効果層が撃つ(`REQUEST_BLOCK_HANDOFF`)。切るだけの口を作ると、
       *   入れ損ねた回に本文が消える。
       * ⚠ ここに在るのは **ack の顔**(`BODY_REWRITTEN` が何をしたかを運ぶ)である ──
       *   `applyBodyRewrite` からは撃たれない(効果層が `cutLines` を直に呼ぶ)。
       */
      kind: 'cut-lines';
      start: number;
      end: number;
      lines: readonly string[];
    }
  | {
      /**
       * 🔴 **章をリンク 1 行にする**(#1439。新しいノートへ切り出したあとの元の側)。
       * ⚠ `start..end` は**生の body** の行(見出しの下)。`lines` は掴んだ時点の行そのもの ── disk 側と
       *   byte 一致しなければ書かない。規則の実体は `chapter-split.ts`(pure)。
       */
      kind: 'chapter-split';
      start: number;
      end: number;
      lines: readonly string[];
      link: string;
      /** 切り出した先(知らせの「開く」と題名に使う。書換の規則は読まない)。 */
      childLid: string;
      childTitle: string;
    }
  | {
      /**
       * 🔴 **リンク 1 行を、切り出した章の本文に戻す**(#1439)。`openLine` が disk と一致しなければ書かない。
       * ⚠ 切り出し先の本文(`text`)は効果層が disk から読む ── `applyBodyRewrite` は渡された字を信じるだけ。
       */
      kind: 'chapter-restore';
      line: number;
      openLine: string;
      text: string;
    }
  | {
      /**
       * 🔴 **本文の塊を動かす**(#684 段①)── `start..end` の行を `toBefore` の前へ。
       * ⚠ 座標は**生の body**(`task` と同じ)。掴んだ時点の行そのもの(`lines`)を添え、
       *   disk 側で byte 一致しなければ書かない(`place-move` の `openLine` と同じ作法)。
       * 🔑 落とし先が自分の中なら **body をそのまま返す**(取りやめ ≠ 競合)。
       */
      kind: 'move-lines';
      start: number;
      end: number;
      toBefore: number;
      lines: readonly string[];
      /** 🔴 落とし先の行の、落とした時点の中身(#1087)。`line-move.ts` の `MoveLines` と同じ。 */
      toBeforeLine: string | null;
      /** 🔴 「元に戻す」だけが持つ、動かす前の本文そのもの(依頼 118-3)。`line-move.ts` の `MoveLines` と同じ。 */
      restore?: { readonly from: string; readonly to: string; readonly redo: MoveLines };
    }
  | {
      /**
       * 🔴 **保存したスタックの中の 1 行を、隣のリンク行と入れ替える**(#633 段④)。
       *
       * ⚠ `line` は**原文の行番号**(0 始まり)、`openLine` は**押した時点のその行そのもの** ──
       *   disk 側と byte 一致しなければ書かない(`place-move` と同じ門。別の窓が行を追加していれば
       *   番号は別の行を指す)。
       * ⚠ 入れ替える相手も**リンクの箇条書きの行**でなければ動かさない ── 見出しや空行と
       *   入れ替えると入れ物の形が崩れる。端(上が無い / 下が無い)では**同じ本文を返す**
       *   (`null` にすると効果層が「本文が変わっている」と嘘の理由を言う ── `place-move` と同じ)。
       */
      kind: 'link-move';
      line: number;
      openLine: string;
      dir: 'up' | 'down';
    }
  | {
      /**
       * 🔴 **表の形を変える**(#708 段②)── markdown の表 ⇄ csv の囲み。
       *
       * ⚠ `line` は**原文の行番号**(0 始まり)。押した表のどの行でもよい ──
       *   範囲は `table-convert.ts` が原文から引き直す(`csv-shape` と同じ作法で、
       *   **その表の行だけ**を差し替える。同じノートに表が 3 つ在っても他は動かない)。
       * 🔴 **式が在る csv は markdown にしない**(user 裁定 2026-09-04)── ここでも
       *   断る(`null`)。⚠ 理由は押した時に binder が既に出しているが、**読んで
       *   から書くまでの間に別の窓が式を書いた**ら、判定できるのはここだけである。
       */
      kind: 'table-format';
      line: number;
      /**
       * 🔴 **csv の表の 1 行目を見出しにする(`true`)/ やめる(`false`)**(#1662 3)。
       * 指定があれば形は変えず(`to` は無視)、囲みの旗 `noheader` だけを書く。省略 = 形を変える(従来)。
       */
      header?: boolean;
      /** 🔴 **押した時点のその行の中身**(#1087)。同じノートに表が 2 つ在るとき、行がずれて別の表を変えない。 */
      openLine: string;
      to: TableFormat;
    }
  | {
      /**
       * 🔴 **添付のダウンロードのファイル名(`attachment.name:` の 1 行)だけを書き換える**
       * (#1220 穴②、裁定 A)。
       *
       * > user の物語:添付の名前の欄を書き換えた。ノートの題名と一緒に、ダウンロードの
       * > ファイル名も変わってほしい。
       *
       * ⚠ **持つのは打たれた字(`typed`)で、出来上がりの名前ではない** ── 拡張子の規則は
       *   **元の名前**(= 書く直前に disk から読んだ `attachment.name`)に依るので、画面が
       *   持つ古い名前で組むと、別の窓が先に変えた名前の拡張子を取り違える。
       * ⚠ **`attachment.name` を持たない本文には何も書かない**(同じ本文を返す = 書かず・言わない)
       *   ── 添付でないノートや、ファイルを持たないリンクのタイルに設定の行を生やさない。
       *   `kind: 'frontmatter'` は鍵が無ければ**足す**ので使えない。
       * ⚠ 書き換えるのは **その 1 行だけ**(`spliceFrontmatterKeys`)── mime / size / asset_key の行と
       *   説明は 1 byte も動かない。
       */
      kind: 'attachment-name';
      typed: string;
    }
  | {
      /**
       * 🔴 **話者を直す**(#952 B6)── 本文の「## 話者」の節の名前を付け替え(同じ名前に揃えれば 1 人にまとまる)、
       * 「## 話者つき文字起こし」を作り直す。節の外は 1 文字も変えない。
       *
       * ⚠ `renames` は `[いまの名前, 新しい名前]` の並び(連鎖しない)。`at` は見出しの日時に使う時刻(epoch ms ──
       *   pure な本層で時計を読まないため、呼び手が渡す)。「## 話者」の節が無い本文は `null` = 断る。
       */
      kind: 'speakers-fix';
      renames: ReadonlyArray<readonly [string, string]>;
      at: number;
    }
  | {
      /**
       * 🔴 **本文の画像の大きさ・寄せを書く**(#1640 ③。🟣 Gemini 依頼 37 の答え「A」)── 画像の直後の
       * `{w=50% align=center}` だけを書き換える。画像の右クリックの「大きさ」「寄せ」が撃つ。
       *
       * ⚠ `line` は**原文の行番号**(0 始まり)、`openLine` は**押した時点のその行の中身**(`task` と同じ門:
       *   別の窓が上へ行を追加して同じ番号が別の行を指す形で、別の画像を変えない)。
       * ⚠ `key` は画像の添付の鍵 ── 同じ行に画像が 2 つあっても、押した物だけを書く。
       * 🔑 渡さなかった札は**いま書かれているものを保つ**、`null` は**外す**(置けるなら外せる)。
       * ⚠ 綴りの読み書きは `image-attrs.ts` の 1 本 ── 描画(読む側)と共用する。
       */
      kind: 'image-attrs';
      line: number;
      openLine: string;
      key: string;
      /** その行の中で、同じ鍵の画像の何番目か(0 始まり。省略 = 最初)。押した 1 つだけを書く。無ければ書かない。 */
      nth?: number;
      w?: number | null;
      align?: ImageAlign | null;
    }
  | {
      /**
       * 🔴 **計った時間の行を直す・消す**(#683 ①)── `- 作業 2026-08-27 06:40–07:03(23:11)` の 1 行。
       *
       * ⚠ `line` は**原文の行番号**(0 始まり)、`openLine` は**押した時点のその行そのもの**(`task` と同じ門:
       *   別の窓が上へ行を追加して同じ番号が別の行を指す形で、別の行を書き換えない)。
       * 🔑 `next` が行の新しい中身、`null` なら**行ごと消す**(前後の行・改行コードは触らない)。
       *   名前の付け替えの字は `features/timer/work-log.ts` の `relabelWorkLine` が作る(綴りを 2 か所に持たない)。
       */
      kind: 'work-log';
      line: number;
      openLine: string;
      next: string | null;
    }
  | {
      /**
       * 🔴 **ウィジェットの状態ブロックを書く / 消す**(v4.0 Phase 2 / PR-08)── ` ```json widget-state="<id>" `。
       *
       * ⚠ 撃つのは**親のボタン**(「ノートへ保存」/「状態を初期化」)だけ ── 箱の合図からは撃たない。
       * 🔑 `state` が `null` なら消す(同じ id のブロックを全部)。在れば差し替え、無ければ本体の囲みの直後へ入れる。
       *   規則は `widget-state-block.ts` の 1 本。上限を超える状態は断る(`null` → `bodyRewriteRefusal` が理由を言う)。
       */
      kind: 'widget-state';
      widgetId: string;
      state: Readonly<Record<string, string>> | null;
    };

/**
 * 箇条書きの `entry:` リンクの行か(`- [題名](entry:<lid>)`)。
 * ⚠ 番号つき(`1.`)も受ける ── 読む側(`bodyLinkTargets`)は印を見ないので、記法を狭めない。
 * 🔴 **題名の括弧は `escapeLinkLabel` が `\[` `\]` `\\` に直して書く**ので、題名の部分は
 *   「`\` + 1 字」か「`]` と `\` 以外」の繰り返しで読む(`[^\]]*` だと `[重要] 議事録` の最初の `]` で切れて
 *   リンク行と認められず、並べ替えが断られていた。#1087)。
 */
const LINK_LINE = /^\s*(?:[-*+]|\d+[.)])\s+\[(?:\\.|[^\]\\])*\]\(entry:[A-Za-z0-9_-]+\)/;

/** 並べ替えの探索が越えない行: 見出し / fence の記号 / 区切り線(#1087)。 */
const LIST_BLOCK_END = /^\s{0,3}(?:#{1,6}(?:\s|$)|```|~~~|([-*_])(?:\s*\1){2,}\s*$)/;

/** 🔴 本文の改行コード（CRLF or LF）を検知する(#1075, #1097)。 */

/**
 * 🔴 **行を組み直すとき、行ごとの改行コードを保つ**(#1087)。
 * ⚠ 直す前は `detectEol` で 1 種類に揃えて `join` していたので、CRLF と LF が混ざったノート
 *   (CRLF のファイルを取り込んで、追記欄で足した等)で 1 か所チェックすると、**全行の改行が CRLF に揃っていた**。
 *   字は消えないが、本文の byte が操作と関係ない所まで変わる(「印の 1 文字だけを書き換える」と食い違う)。
 * 🔑 行の数が変わっていなければ、元の改行をそのまま当てる。変わっていたら今までどおり揃える。
 */
function rejoinLines(body: string, lines: readonly string[]): string {
  const seps = body.match(/\r?\n/g) ?? [];
  if (seps.length !== lines.length - 1) return lines.join(detectEol(body));
  let out = lines[0] ?? '';
  for (let i = 1; i < lines.length; i++) out += seps[i - 1]! + lines[i]!;
  return out;
}

/**
 * 🔴 **本文から指定行の字を取り出す**(#1097)。
 *
 * ⚠ `body.split('\n')` は全文を配列化するため、長大なノートで 1 行だけ
 *   調べたい場合に大きなメモリ・CPU 負荷を生む。
 */
function getLine(body: string, lineIndex: number): string | undefined {
  if (!Number.isInteger(lineIndex) || lineIndex < 0) return undefined;
  let start = 0;
  let cur = 0;
  while (cur < lineIndex) {
    const idx = body.indexOf('\n', start);
    if (idx === -1) return undefined;
    start = idx + 1;
    cur += 1;
  }
  const end = body.indexOf('\n', start);
  const raw = end === -1 ? body.slice(start) : body.slice(start, end);
  return raw.endsWith('\r') ? raw.slice(0, -1) : raw;
}

/**
 * 🔴 **押した時点の行の中身を、画面の本文から取り出す**(#1087。`task` などの `openLine`)。
 *
 * ⚠ 書換の側が比べる行(`splitLines` の行 = 改行の `\r` を落とした字)と**同じ取り方**にする。
 *   無い行は `null`(運び手は断る側に倒す ── 当てずっぽうの空文字を運ばない)。
 */
export function bodyLineAt(body: string, line: number): string | null {
  return getLine(body, line) ?? null;
}

/**
 * 🔴 **リンク行を隣と入れ替える**(#633 段④)── 2 行以外は 1 byte も動かさない。
 *
 * ⚠ 門は 4 つ:①行が原文の範囲に在る ②`openLine` と byte 一致 ③その行がリンク行
 *   ④fence の中ではない。1 つでも外れれば `null` = 断る(当てずっぽうで別の行を書かない)。
 * 🔑 端(同じ字下げの相手が、見出し・fence・並びの終わりまでに無い)は **`body` をそのまま返す** ── 済んでいる。
 *   空行・メモの行・字下げした子の行は読み飛ばして次のリンク行と入れ替える(#1087)。
 */
function moveLinkLine(
  body: string,
  rw: { line: number; openLine: string; dir: 'up' | 'down' },
): string | null {
  const fm = frontmatterLineCount(body);
  if (!Number.isInteger(rw.line) || rw.line < fm) return null;
  const lines = splitLines(body);
  const cur = lines[rw.line];
  if (cur === undefined || cur !== rw.openLine) return null;
  if (!LINK_LINE.test(cur)) return null;
  if (insideFence(lines, fm, rw.line)) return null;
  // 🔴 隣が空行・メモの行・字下げした子の行でも、次のリンク行(同じ字下げ)まで読み飛ばして入れ替える(#1087)。
  //   ⚠ 見出し・fence・区切り線・より浅い字下げの行に当たったら、そこが並びの端 ── 何もしない。
  const indentOf = (l: string): number => /^\s*/.exec(l)![0].length;
  const curIndent = indentOf(cur);
  const step = rw.dir === 'up' ? -1 : 1;
  let to = -1;
  for (let i = rw.line + step; i >= fm && i < lines.length; i += step) {
    const l = lines[i]!;
    if (insideFence(lines, fm, i) || LIST_BLOCK_END.test(l)) break;
    if (l.trim() === '') continue;
    const ind = indentOf(l);
    if (ind < curIndent) break;
    if (ind === curIndent && LINK_LINE.test(l)) {
      to = i;
      break;
    }
  }
  if (to < 0) return body;
  const other = lines[to]!;
  lines[rw.line] = other;
  lines[to] = cur;
  return rejoinLines(body, lines);
}

// チェック行の読み方(`TASK_LINE`)は `task-line.ts` が正本(書式バーの「チェック」と共有。#1087)。

/** `applyTaskRun` の結果(#1173)。 */
export interface TaskRunApplied {
  /** 書き換えた本文。⚠ 何も動かなければ**同じ文字列**(呼び側が「書かない」を選べる)。 */
  readonly body: string;
  /** 実際に印を動かした行の数(元から目的の状態だった行は数えない)。 */
  readonly changed: number;
  readonly skipped: {
    /** 繰り返しの規則の行(触らない)。 */
    readonly repeat: number;
    /** チェック項目でなくなっていた行 / 範囲外 / fence の中(当てずっぽうで書かない)。 */
    readonly invalid: number;
  };
}

/**
 * 🔴 **チェック項目の印を、並びでそろえる**(#1173)。
 *
 * 🔑 門は 1 行ごとに 3 つ:①原文の範囲に在り、frontmatter の外 ②`TASK_LINE` に当たる
 *   (= 項目でなくなった行は書かない)③fence の中ではない(`insideFence` の 1 本)。
 *   外れた行は**数えて飛ばす**(1 本の外れで他を止めない ── 15 件のうち 1 件が
 *   ずれていても、残りは正しい行である)。
 * ⚠ **繰り返しの規則の行は書かない**(`readLineDate(line).repeat !== null`。判定は
 *   `materializeRepeat` と同じ 1 本)。
 * ⚠ **印の 1 文字だけ**を書き換える(行を組み直さない)。
 */
export function applyTaskRun(
  body: string,
  targets: readonly number[],
  to: 'done' | 'open',
  /** 🔴 押した時点の各行の中身(`targets` と同じ並び。#1087)。違う行・足りない行は `invalid` に数えて飛ばす。 */
  openLines: readonly string[],
): TaskRunApplied {
  const lines = splitLines(body);
  const fm = frontmatterLineCount(body);
  // 🔴 fence に加えて、読む側(`task-count.ts`)が読まない行(隠しメモ・字下げコード・数式)も書かない(#1087)
  const fenced = fenceMask(lines, fm);
  const hiddenMask = hiddenTaskMask(lines);
  const mask = fenced.map((f, i) => f || hiddenMask[i] === true);
  let changed = 0;
  let repeat = 0;
  let invalid = 0;
  const seen = new Set<number>();
  for (let k = 0; k < targets.length; k++) {
    const at = targets[k]!;
    // ⚠ 同じ行を 2 度数えない(面が入れ子を二重に拾っても、数は 1 件)
    if (seen.has(at)) continue;
    seen.add(at);
    const line = lines[at];
    if (
      !Number.isInteger(at) ||
      at < fm ||
      line === undefined ||
      mask[at] === true ||
      // 🔴 押した時点の中身と違う行は書かない(別の窓が行を追加して、同じ番号が別の項目を指す形。#1087)
      openLines.length !== targets.length ||
      openLines[k] !== line
    ) {
      invalid++;
      continue;
    }
    const m = TASK_LINE.exec(line);
    if (m === null) {
      invalid++;
      continue;
    }
    const found = readLineDate(line);
    if (found !== null && found.repeat !== null) {
      repeat++;
      continue;
    }
    const checked = m[2]!.toLowerCase() === 'x';
    if (checked === (to === 'done')) continue;
    const pos = m[1]!.length + 1; // `[` の次
    lines[at] = line.slice(0, pos) + (to === 'done' ? 'x' : ' ') + line.slice(pos + 1);
    changed++;
  }
  return {
    body: changed === 0 ? body : rejoinLines(body, lines),
    changed,
    skipped: { repeat, invalid },
  };
}

/**
 * 🔴 **そろえた結果の知らせ**(#1173)。⚠ 繰り返しを飛ばした回と、**何も動かなかった回**だけ
 * 言う(普通に動いた回は画面の印が答えである)。
 * 🔑 字は**画面で何が起きたか**で書く ── 「繰り返し」は規則の行(`毎週` など)のこと。
 */
export function taskRunNotice(run: TaskRunApplied, to: 'done' | 'open'): string {
  const parts: string[] = [];
  // 🔴 未完了へは「戻しました」(台帳 #1852 I2 / 依頼 114-2。Gemini 回答 = 推薦 A の字)
  if (run.changed > 0) parts.push(`${run.changed} 件を${to === 'done' ? '完了にしました' : '未完了に戻しました'}`);
  if (run.skipped.repeat > 0) parts.push(`${run.skipped.repeat} 件は繰り返しなので触りませんでした`);
  if (parts.length === 0) return to === 'done' ? 'すべて完了になっています' : 'すべて未完了になっています';
  return parts.join(' / ');
}

/**
 * 🔴 **色を選び直した回の知らせ**(#1254 §2 欠陥 5)。
 *
 * > user の物語:見本を押して色を選んだ。本文の字が上書きされたが、**元の色を覚えていなければ
 * >   戻せない**(履歴に積まない書換 = 印の 1 件と同じ amend)。だから**元と新しい綴りを
 * >   そのまま**言う ── これを見れば、同じ見本を押して元の色を選び直せる。
 *
 * ⚠ 綴りは**加工しない**(`from` / `to` は 6 桁小文字だが、将来綴りが広がっても大文字小文字を
 *   変えない)。⚠ **同じ色を選んだ回はここへ来ない** ── 本文が 1 byte も変わらないので、呼び側
 *   (`store-effects.ts`)が書く前に返る(言う物が無い)。ここで二重に守らない(守ると、
 *   呼び側の「色の書換だけが言う」の門を外しても同じ結果になり、その門を誰も守れなくなる)。
 */
export function colorRewriteNotice(from: string, to: string): string {
  return `${from} → ${to} に書き換えました`;
}

/**
 * 🔴 **ファイル名を揃えた回の知らせ**(#1264 §1)。
 *
 * > user の物語:題名の欄に 1 回焦点を入れて離れただけ(打っていない)でも、題名と食い違っている
 * >   添付はファイル名が書き換わる。**黙って変わると、ダウンロードしたときに初めて気づく**。
 * >   だから**元と新しい名前をそのまま**言う(戻したければ、題名を直せば同じ道で揃う)。
 *
 * ⚠ 名前は**加工しない**(「」で囲むだけ ── メッセージへ積むとき `sanitizeMessageText` が「」の中身を潰す。
 *   素のままだと添付名が積まれた記録に残る)。⚠ **名前が変わらなかった回はここへ来ない** ── 本文が 1 byte も動かないので
 *   呼び側(`store-effects.ts`)が書く前に返る(`colorRewriteNotice` と同じ。ここで二重に守らない)。
 */
export function attachmentNameRewriteNotice(from: string, to: string): string {
  return `ファイル名を「${from}」→「${to}」にしました`;
}

/** 前書きの中の `tags:` の行数(字下げした行も数える ── 読む側は子行も読む)。 */
function tagKeyLines(body: string): number {
  const n = frontmatterLineCount(body);
  if (n === 0) return 0;
  return body
    .split('\n')
    .slice(1, n - 1)
    .filter((l) => /^\s*tags\s*:/.test(l)).length;
}

/** タグ 1 つに何が起きたか(#640)。⚠ `wrote` 以外は**本文が変わっていない**。 */
export type TagOutcome = 'wrote' | 'unchanged' | 'limit' | 'invalid';

export interface TagsApplied {
  /** 書き換えた本文。⚠ **1 つも動かなければ `null`**(同じ本文を書き直さない)。 */
  readonly body: string | null;
  /** 打った字ごとの結果。⚠ 鍵は**打った字そのもの**(正規化前 ── 画面に出すため)。 */
  readonly outcomes: ReadonlyMap<string, TagOutcome>;
  /**
   * 🔴 **書かなかった理由が「このノートには書けない」のとき**(#1087)。⚠ `body` は `null` で、
   *   `outcomes` は空 ── 「既に付いていた」「上限」と混ぜない(呼び側は別の字で言う)。
   * - `unreadable` = 前書きが読めない(閉じの `---` が無い / 大きすぎる)。⚠ 読めた分は空なので、
   *   そのまま書くと既存のタグが**黙って消える**。
   * - `unwritable` = 読めているが、書く行が無い(字下げした入れ子の中の `tags:`)。
   *   ⚠ 読む側は子行も読むが、書く側は最上位の行しか書かない。
   */
  readonly refused?: 'unreadable' | 'unwritable';
}

/**
 * 🔴 **タグを並びのまま当て、1 つずつの理由も返す**(#640)。
 *
 * ⚠ 直す前は呼び側が `applyBodyRewrite` を 1 タグずつ呼び、返り値の `null` を
 *   数えていた ── その `null` は「**既に付いている**」と「**上限で付かない**」の
 *   両方なので、画面には「0 件に付けました / 1 件は**既に付いていました**」という
 *   **事実と違う字**が出ていた(付いていないのに「既に付いていました」)。
 *
 * 🔑 だから理由を**通す**。⚠ 書く規則そのものは `withTagResult` 1 つで、
 *   ここは並びを畳むだけである(§7 ── 2 本目の規則を書かない)。
 * ⚠ **並びは畳む**(#637)── 途中の 1 つが動かなくても止めない。
 *   1 つでも動いたら書く、1 つも動かなければ `null`。
 */
export function applyTagsToBody(
  body: string,
  tags: readonly string[],
  mode: 'add' | 'remove',
): TagsApplied {
  /**
   * 🔴 **前書きが読めないノートには書かない**(#1087)。⚠ 直す前は `readTagSlots` が空を返すので、
   *   `tags: [買い物, 家事]` のあるノートに `請求` を付けると `tags: [請求]` になり、既存のタグが消えた。
   *   判定は `frontmatterProblem` 1 本(右のペインが書かせないのと同じ規則)。
   */
  const problem = frontmatterProblem(body)?.kind;
  // 🔴 タグの書き方が読み違えられる形のノートにも書かない(#1163 依頼 318)── 書き直した行の外に残りの行が取り残される
  if (problem === 'unreadable' || problem === 'tags')
    return { body: null, outcomes: new Map(), refused: 'unreadable' };
  const slots = readTagSlots(body);
  let cur = slots.flatMap((x) => ('tag' in x ? [x.tag] : []));
  let moved = false;
  const outcomes = new Map<string, TagOutcome>();
  for (const tag of tags) {
    const r = withTagResult(cur, tag, mode);
    if (!r.ok) {
      outcomes.set(tag, r.reason);
      continue;
    }
    cur = r.tags;
    moved = true;
    outcomes.set(tag, 'wrote');
  }
  if (!moved) return { body: null, outcomes };
  /**
   * 🔴 **読めなかった項(長すぎる名前 / 上限を越えた分)は、元の位置のまま書き戻す**(#1087)。
   * ⚠ 読めたものだけで `tags:` を作り直すと、触っていない名前が**黙って消える**。
   *   読めた項は今の `cur` に残っているものだけ、新しく足した名前は末尾へ。
   */
  const written: string[] = [];
  const placed: string[] = [];
  for (const x of slots) {
    if ('raw' in x) written.push(x.raw);
    else if (cur.some((c) => sameTag(c, x.tag))) {
      written.push(cur.find((c) => sameTag(c, x.tag))!);
      placed.push(x.tag);
    }
  }
  for (const c of cur) if (!placed.some((p) => sameTag(p, c))) written.push(c);
  // ⚠ 空になったら **鍵ごと消す**(`tags: []` を残さない ── 読み手が
  //    「空のタグが 1 つ在る」と読む形を作らない)
  /**
   * 🔴 **読んでいた key が別名(`Tags` / `tag` / `keywords`)なら、その行は消して `tags:` に寄せる**(依頼 175)。
   * ⚠ 残すと、`tags:` を書いたあと「タグを全部外した」(= `tags:` を消した)ときに別名の行が読み直されて、外したタグが戻る。
   *   user が書き換えようとしたタグの行だけを動かす ── 他の key には触らない。
   */
  const readKey = tagsMetaKey(parseFrontmatter(body).meta);
  const next = spliceFrontmatterKeys(body, {
    tags: written.length === 0 ? undefined : written,
    ...(readKey !== null && readKey !== 'tags' ? { [readKey]: undefined } : {}),
  });
  /**
   * 🔴 **書く行が無いなら書かない**(#1087)。
   * ⚠ 読む側は字下げした入れ子の子行(`meta:` の下の `tags:`)も読むが、書く側は最上位の行しか
   *   書かない。入れ子のタグを外すと本文は 1 バイトも変わらないのに「外しました」と言い、
   *   他のタグが残っていると最上位に `tags:` が増えて**同じ鍵が 2 本**になる(片方を消すと隠れた行が戻る ── #641)。
   * 🔑 見るのは書いた**結果**だけ ── 本文が動かない / `tags:` の行が増えた、のどちらかなら断る。
   *   (読み戻した件数では見ない: 上限を越えた分は読まれないので、件数が合わない形が正しい書換にも在る)
   */
  if (next === body || tagKeyLines(next) > Math.max(1, tagKeyLines(body)))
    return { body: null, outcomes: new Map(), refused: 'unwritable' };
  return { body: next, outcomes };
}

/**
 * 添付のファイル名の 1 行を書き換える(#1220)。⚠ `attachment.name` が文字列で無ければ**何もしない**。
 * 鍵の有無の見方は `readAttachmentMeta`(= `parseFrontmatter`)と同じ。
 */
function rewriteAttachmentName(body: string, typed: string): string {
  const current = parseFrontmatter(body).meta['attachment.name'];
  if (typeof current !== 'string') return body;
  return spliceFrontmatterKeys(body, { 'attachment.name': attachmentFileName(typed, current) });
}

/**
 * 書き換える。⚠ **できなければ `null`**(呼び側が「何も起きなかった」を
 * user に言えるようにする ── 黙って別の行を書き換えない)。
 */
/** 集約の書き先。⚠ `tags` / `tag` / `keywords`(文書タグ)とは別の key にする。 */
export const BODY_TAGS_KEY = 'body-tags';

/**
 * 🔴 **本文中のタグを `body-tags:` に写す**(#550)。変わらないなら同じ本文を返す。
 * ⚠ 閉じていない frontmatter は修理が走るので触らない。
 */
function syncBodyTagsKey(body: string): string {
  if (frontmatterProblem(body) !== null) return body;
  const want = bodyTags(body);
  const cur = parseFrontmatter(body).meta[BODY_TAGS_KEY];
  const have =
    cur === undefined || cur === null
      ? []
      : (Array.isArray(cur) ? cur : [cur]).map((x) => String(x));
  if (want.length === have.length && want.every((t, i) => t === have[i])) return body;
  if (want.length === 0 && cur === undefined) return body;
  return spliceFrontmatterKeys(body, { [BODY_TAGS_KEY]: want.length === 0 ? undefined : want });
}

export function applyBodyRewrite(body: string, rewrite: BodyRewrite): string | null {
  if (rewrite.kind === 'form-vars') {
    let next = body;
    const keys: Record<string, FrontmatterValue | undefined> = {};
    for (const [name, v] of Object.entries(rewrite.values)) {
      if (v === undefined) next = removeNestedVar(next, name);
      keys[`vars.${name}`] = v;
    }
    next = spliceFrontmatterKeys(next, keys);
    return next === body ? null : next;
  }
  if (rewrite.kind === 'form-row') {
    const plan = planFormRow(
      body,
      rewrite.mode === 'add'
        ? { mode: 'add', table: rewrite.table, fields: rewrite.fields, cells: rewrite.cells }
        : {
            mode: 'update',
            table: rewrite.table,
            fields: rewrite.fields,
            cells: rewrite.cells,
            row: rewrite.row ?? 0,
            ...(rewrite.openRow === undefined ? {} : { openRow: rewrite.openRow }),
          },
    );
    return plan.ok && plan.body !== body ? plan.body : null;
  }
  if (rewrite.kind === 'frontmatter') {
    const next = spliceFrontmatterKeys(body, rewrite.keys);
    return next === body ? null : next;
  }
  if (rewrite.kind === 'entry-date') {
    const cur = parseFrontmatter(body).meta['date'];
    const value =
      rewrite.date === null
        ? undefined
        : rewrite.raw !== undefined
          ? rewrite.raw
          : withScheduleDate(typeof cur === 'string' ? cur : '', rewrite.date, rewrite.time);
    // ⚠ 変わらない回は同じ本文を返す(= 書かない・言わない)。`null` は「断る」で、同じ日を押し直した回に偽の断りを出さない。
    //   値が同じなら行にも触れない(時刻つきの値は書き直すと引用符が付くので、字を変えない)
    if (typeof cur === 'string' && value === cur) return body;
    return spliceFrontmatterKeys(body, { date: value });
  }
  if (rewrite.kind === 'body-tags-sync') return syncBodyTagsKey(body);
  if (rewrite.kind === 'line-date') return rewriteLineDate(body, rewrite);
  if (rewrite.kind === 'undo-append') return removeInsertedLines(body, rewrite.lines, rewrite.at);
  if (rewrite.kind === 'tag') {
    /**
     * ⚠ **読む規則も書く規則も既存の 1 本**(`readTags` / `withTag` /
     *   `spliceFrontmatterKeys`)── ここで 2 本目を書かない。
     * ⚠ 変わらないとき(既に在る / 元から無い)は `null` ── 呼び側が
     *   「書かない」を選べる(同じ本文を書き直して更新日時だけ動かさない)。
     */
    // 🔑 **書く形と、理由を数える形は同じ 1 本**(#640)── 下の `applyTagsToBody`
    return applyTagsToBody(body, rewrite.tags, rewrite.mode).body;
  }
  if (rewrite.kind === 'task-run') {
    /**
     * ⚠ 項目として読めた行が **1 つも無い**ときは `null` = 断る(画面の行番号が古い)。
     *   ⚠ 読めた行が在って元から全部そろっていれば**同じ本文**を返す(= 書かない・言わない)。
     */
    const r = applyTaskRun(body, rewrite.lines, rewrite.to, rewrite.openLines);
    const valid = new Set(rewrite.lines).size - r.skipped.invalid;
    return valid <= 0 ? null : r.body;
  }
  if (rewrite.kind === 'color') return rewriteColor(body, rewrite);
  if (rewrite.kind === 'repeat-done') return materializeRepeat(body, rewrite);
  if (rewrite.kind === 'repeat-move') return moveRepeatOccurrence(body, rewrite);
  if (rewrite.kind === 'place-move') return movePlace(body, rewrite);
  if (rewrite.kind === 'place-move-group') return movePlaces(body, rewrite.moves);
  if (rewrite.kind === 'place-group') return groupPlaces(body, rewrite.members);
  if (rewrite.kind === 'place-ungroup') return ungroupPlace(body, rewrite);
  if (rewrite.kind === 'place-size') return resizePlace(body, rewrite);
  if (rewrite.kind === 'place-remove') return removePlace(body, rewrite);
  if (rewrite.kind === 'place-raise') return raisePlace(body, rewrite);
  if (rewrite.kind === 'place-lower') return lowerPlace(body, rewrite);
  if (rewrite.kind === 'place-line-remove') return removePlaceLine(body, rewrite);
  if (rewrite.kind === 'place-shape') return setPlaceShape(body, rewrite, rewrite.shape);
  if (rewrite.kind === 'place-style') return setPlaceStyle(body, rewrite, rewrite.style);
  if (rewrite.kind === 'place-add') {
    if (rewrite.image !== undefined) return addPlaceImage(body, rewrite.x, rewrite.y, rewrite.image);
    if (rewrite.entry !== undefined) return addPlaceEntry(body, rewrite.x, rewrite.y, rewrite.entry);
    return rewrite.template === undefined
      ? addPlace(body, rewrite.x, rewrite.y)
      : addPlaceTemplate(body, rewrite.x, rewrite.y, rewrite.template);
  }
  if (rewrite.kind === 'place-rect') return setPlaceRect(body, rewrite, rewrite.rect);
  if (rewrite.kind === 'place-text') return setPlaceText(body, rewrite, rewrite.before, rewrite.text);
  if (rewrite.kind === 'place-connect') {
    return connectPlaces(body, {
      from: rewrite.from,
      to: rewrite.to,
      fromAnchor: rewrite.fromAnchor,
      toAnchor: rewrite.toAnchor,
    });
  }
  if (rewrite.kind === 'link-move') return moveLinkLine(body, rewrite);
  if (rewrite.kind === 'csv-cell') return rewriteCsvCell(body, rewrite);
  if (rewrite.kind === 'csv-shape') return rewriteCsvShape(body, rewrite);
  if (rewrite.kind === 'table-format') return rewriteTableFormat(body, rewrite);
  if (rewrite.kind === 'attachment-name') return rewriteAttachmentName(body, rewrite.typed);
  if (rewrite.kind === 'speakers-fix') {
    const r = fixSpeakers(body, rewrite.renames, transcriptLinesOf(body), new Date(rewrite.at));
    return r === null ? null : r.body;
  }
  if (rewrite.kind === 'widget-state') {
    if (rewrite.state === null) return removeWidgetStateBlock(body, rewrite.widgetId);
    const r = upsertWidgetStateBlock(body, rewrite.widgetId, rewrite.state);
    return r.ok ? r.body : null;
  }
  if (rewrite.kind === 'image-attrs') {
    // 🔑 行ごとの改行コードを保つ(偶数番目が行、奇数番目が改行)
    const parts = body.split(/(\r\n|\n)/);
    const line = parts[rewrite.line * 2];
    if (line === undefined) return null;
    // 🔴 押した時点の中身と違う行は書かない(`task` と同じ。#1087)
    if (line !== rewrite.openLine) return null;
    const patch: { w?: number | null; align?: ImageAlign | null } = {};
    if (rewrite.w !== undefined) patch.w = rewrite.w;
    if (rewrite.align !== undefined) patch.align = rewrite.align;
    const next = writeImageAttrs(line, rewrite.key, patch, rewrite.nth ?? 0);
    // 画像が無い / 変わらないときは書かない(同じ本文を書き直して更新日時だけ動かさない)
    if (next === null || next === line) return null;
    parts[rewrite.line * 2] = next;
    return parts.join('');
  }
  if (rewrite.kind === 'work-log') {
    // 🔑 行ごとの改行コードを保つ(偶数番目が行、奇数番目が改行)
    const parts = body.split(/(\r\n|\n)/);
    const at = rewrite.line * 2;
    if (parts[at] === undefined || parts[at] !== rewrite.openLine) return null;
    if (rewrite.next !== null) {
      parts[at] = rewrite.next;
      return parts.join('');
    }
    // 消す: その行と、後ろの改行(最後の行なら前の改行)を取り除く
    if (parts[at + 1] !== undefined) parts.splice(at, 2);
    else if (at > 0) parts.splice(at - 1, 2);
    else parts.splice(at, 1);
    return parts.join('');
  }
  // 🔑 塊の移動と差し込みは `line-move.ts` の 1 本(#684)── 取りやめは body をそのまま返す
  if (rewrite.kind === 'chapter-split') return applyChapterSplit(body, rewrite);
  if (rewrite.kind === 'chapter-restore') return applyChapterRestore(body, rewrite);
  if (rewrite.kind === 'move-lines') return moveLines(body, rewrite);
  if (rewrite.kind === 'insert-lines')
    return insertLines(body, rewrite.toBefore, rewrite.lines, rewrite.anchor ?? undefined);
  if (rewrite.kind === 'adopt-images') {
    /**
     * ⚠ **規則を書き直さない** ── 拾う側(`externalImageUrls`)と当てる側は
     *   `acceptsExternalImage` の 1 本を共有する(§7「判定を増やさない」)。
     * ⚠ 変わらなければ `null` ── 同じ本文を書き直して更新日時だけ動かさない。
     */
    const next = rewriteAdopted(body, new Map(Object.entries(rewrite.adopted)), acceptsExternalImage);
    return next.text === body ? null : next.text;
  }
  /**
   * 🔴 **切り取り**(#684 段③)。
   *
   * ⚠ **ここは「合流」の口である** ── 保存に失敗した状態(`phase: 'error'`)から
   *   基底へ書換を当て直す経路(`slices/block-ops.ts` の `BODY_REWRITTEN`)が通る。
   *   🔴 1 稿目は「配線の取り違えだから何もしない」と書いて `null` を返していたが、
   *   **事実と違った**(着地前レビュー 💭-2)── そこで捨てると基底に切り取りが
   *   反映されず、**再保存で塊が元へ戻って二重になる**。
   * 🔑 撃つ口が増えるわけではない ── 段③ を**始める**のは効果層の 1 か所だけで
   *   (`REQUEST_BLOCK_HANDOFF`。必ず「入れてから」)、ここはその ack を当て直すだけである。
   */
  if (rewrite.kind === 'cut-lines') return cutLines(body, rewrite)?.body ?? null;
  const lines = splitLines(body);
  const line = lines[rewrite.line];
  if (line === undefined) return null;
  // 🔴 押した時点の中身と違う行は書かない(別の窓が行を追加して、同じ番号が別の項目を指す形。#1087)
  if (line !== rewrite.openLine) return null;
  const m = TASK_LINE.exec(line);
  if (m === null) return null;
  // 🔴 読む側が読まない行(隠しメモ・コード・数式)は書かない(#1087。`hiddenTaskMask` は読む側と共通)
  if (hiddenTaskMask(lines)[rewrite.line] === true) return null;
  const checked = m[2]!.toLowerCase() === 'x';
  /**
   * ⚠ **書き換えるのは印の 1 文字だけ** ── 行を組み直すと、
   *   `-   [ ]  やること` のような空白の入れ方が勝手に整形される
   *   (本文を byte 無傷で戻す規律)。
   */
  const at = m[1]!.length + 1; // `[` の次
  lines[rewrite.line] = line.slice(0, at) + (checked ? ' ' : 'x') + line.slice(at + 1);
  return rejoinLines(body, lines);
}

/**
 * 🔴 **色コードを 1 つ書き換える**(#1224)。
 *
 * ⚠ **その色コードの字(6 桁)だけ**を入れ替える ── 行を組み直さず、**本文の前後は 1 バイトも動かさない**
 *   (改行の種類・同じ行の別の色・別の行はそのまま)。同じ字に変えるなら本文をそのまま返す(= 書かない)。
 * ⚠ 当たらなければ `null`(断る): 行が無い / 囲みの中 / `nth` 番目が無い / 字が `from` と違う。
 */
function rewriteColor(
  body: string,
  rewrite: { line: number; nth: number; from: string; to: string },
): string | null {
  const lines = splitLines(body);
  const line = lines[rewrite.line];
  if (line === undefined) return null;
  // コード囲みの中の字はインラインコードではない(描く側も数えない)
  for (const f of fencesBelowFrontmatter(body)) {
    if (f.start <= rewrite.line && rewrite.line <= f.end) return null;
  }
  const next = replaceColorSpan(line, rewrite.nth, rewrite.from, rewrite.to);
  if (next === null) return null;
  if (next === line) return body;
  // その行の先頭の位置(`splitLines` は `\n` で割って `\r` を落とす ── k 行目は k 個目の `\n` の次)
  let at = 0;
  for (let i = 0; i < rewrite.line; i += 1) at = body.indexOf('\n', at) + 1;
  return body.slice(0, at) + next + body.slice(at + line.length);
}

/**
 * 🔴 **1 行の日付を書き換える**(面から予定を動かす ── 双方向の実体)。
 *
 * ⚠ **チェック項目の行だけ**を書き換える。散文の行に日付を挿さない ──
 *   盤面に出ているのはチェック項目だけなので、それ以外の行を触る道が無い。
 *   ⚠ そして行番号は**描いた時**のものなので、ずれていたら `null` を返して
 *   **当てずっぽうで別の行を書き換えない**(`kind: 'task'` と同じ作法)。
 *
 * ⚠ **原文を splice する**(行を組み直さない)── 組み直すと
 *   `-   [ ]  やること` のような空白の入れ方が勝手に整形される。
 */
function rewriteLineDate(
  body: string,
  rewrite: {
    line: number;
    openLine: string;
    date?: string | null;
    time?: string | null;
    until?: string | null;
    timeEnd?: string | null;
    repeat?: RepeatUnit | null;
    allDay?: boolean;
  },
): string | null {
  const lines = splitLines(body);
  const line = lines[rewrite.line];
  if (line === undefined) return null;
  // 🔴 押した時点の中身と違う行は書かない(`task` と同じ。#1087)
  if (line !== rewrite.openLine) return null;
  if (!TASK_LINE.test(line)) return null;
  if (hiddenTaskMask(lines)[rewrite.line] === true) return null; // 読む側が読まない行(#1087)
  const found = readLineDate(line);
  let next: string;
  if (rewrite.date === undefined) {
    /**
     * 🔴 **刻みだけ付け替える**(#855 段 0 の 3 つ目)── 日付・時刻・期間は
     * **書かれているものをそのまま**書き戻す。
     *
     * ⚠ 上の「日付を差し替える」枝と**同じ関数**(`formatLineDate`)で組む ──
     *   書く口を 2 つ持つと、片方が区切りを変えた日に食い違う(§7)。
     * ⚠ 日付が無い行では**何もしない** ── 繰り返しは開始日から曜日を取るので、
     *   日付の無い行に `毎週` だけ書いても読む側は拾わない(`readLineDate` は
     *   日付の直後からしか刻みを拾わない)= **書いたのに何も起きない**形になる。
     */
    if (found === null) return null;
    next =
      line.slice(0, found.start) +
      formatLineDate(
        found.date,
        found.time,
        found.until,
        rewrite.repeat === undefined ? found.repeat : rewrite.repeat,
        // ⚠ 振替は従来どおり渡さない(この枝は刻みだけ付け替える)
        undefined,
        // 🔴 書かれている**時刻の幅もそのまま**書き戻す(#855 段 C′)
        found.timeEnd,
        // 🔴 終日の語もそのまま(台帳 #344 の残り ── 刻みを付け替えただけで `終日` が消えない)
        found.allDay,
      ) +
      line.slice(found.end);
  } else if (rewrite.date === null) {
    // 日付を外す。⚠ 元から無ければ**何も起きていない**
    if (found === null) return null;
    const before = line.slice(0, found.start);
    const after = line.slice(found.end);
    /**
     * ⚠ **区切りに置いた空白 1 つだけを戻す。**
     * 🔑 両側が空白のときだけ 1 つ落とす ── 落とさないと空白が 2 つ空き、
     *   落としすぎると `- [ ]` の印と中身がくっつく(**行の意味が変わる**)。
     */
    next =
      /[ \t]$/.test(before) && (after === '' || /^[ \t]/.test(after))
        ? before.slice(0, -1) + after
        : before + after;
  } else if (found === null) {
    /**
     * 日付を付ける。⚠ 区切りの空白は `insertionForLineDate` 1 か所が決める(§7)。
     * 🔴 **起点の添え(`(起点: …・N回目)`)の手前へ挿す**(#2153 段 2)── 添えは行末でしか読まれないので、
     *   後ろへ足すと引き継ぎの起点・滞留バッジが消える。添えが無ければ行末(従来どおり)。
     */
    const at = scheduleInsertAt(line);
    next =
      line.slice(0, at) +
      insertionForLineDate(
        line.slice(0, at),
        rewrite.date,
        rewrite.time,
        rewrite.until,
        rewrite.repeat,
        // 🔴 幅も一緒に書く(日付を外した予定を「元に戻す」で、時刻の幅ごと戻す ── #855)
        rewrite.timeEnd,
        // 🔴 終日の語も(外した予定を戻したら `終日` ごと戻る ── 台帳 #344 の残り)
        rewrite.allDay,
      ) +
      line.slice(at);
  } else {
    // 日付を差し替える。⚠ **記法の範囲だけ**を入れ替える(前後の字は 1 バイトも動かさない)
    next =
      line.slice(0, found.start) +
      formatLineDate(
        rewrite.date,
        rewrite.time,
        rewrite.until,
        // 🔴 **渡されていなければ元の刻みを保つ**(#344 段②)── 日を動かしただけで
        //    `毎週` が消えたら、user は「勝手に消された」と読む(時刻と同じ向き)
        rewrite.repeat === undefined ? found.repeat : rewrite.repeat,
        // 🔴 振替の字は保つ(#855 段 B-1)── 落とすと動かす前の日の回が規則から出直して、2 枚に見える
        found.substitutes,
        /**
         * 🔴 **時刻の幅は、始まりが動かなければ保つ**(#855 段 C′)。
         * ⚠ 日だけ動かしたのに `14:00..15:00` が `14:00` に縮んだら、それは user が
         *   頼んでいない変更である(刻み `毎週` を保つのと同じ向き)。
         * ⚠ 始まりの時刻が**変わる**呼び出しでは古い終わりを持ち越さない
         *   (別の幅になってしまう)。
         */
        // 🔴 渡されたら**それを書く**(#855 段 B-1。縁を引いた / 動かした)── `null` は「幅なし」
        rewrite.timeEnd !== undefined
          ? rewrite.timeEnd
          : found.time !== null && rewrite.time === found.time
            ? found.timeEnd
            : null,
        // 🔴 終日の語は、日を動かしても保つ(台帳 #344 の残り。時刻が付く / 期間になるときは書かれない ── `formatLineDate`)。
        //    渡されたらそれに従う(時刻を付けた予定を「元に戻す」で、`終日` が戻る)
        rewrite.allDay ?? found.allDay,
      ) +
      // 🔴 終わりを**書き直す**ときは、幅として読まれなかった古い終わり(`..02:00`)も一緒に差し替える
      //    (残すと `14:00..15:00..02:00` になる)。⚠ 終わりを渡さない動かし方では 1 バイトも触らない
      line.slice(
        found.end + (typeof rewrite.timeEnd === 'string' ? found.strayEnd : 0),
      );
  }
  if (next === line) return null;
  lines[rewrite.line] = next;
  return rejoinLines(body, lines);
}

/**
 * 🔴 **繰り返しの「その回」を実体の行にする**(#344 段②)。
 *
 * ⚠ 増やした行は**規則の行のすぐ下**に入れる ── 2 つの理由がある:
 *   ① 規則と記録が並ぶので、本文だけ読んでも意味が取れる
 *   ② 🔑 **規則の行の行番号が動かない** ── 動くと、画面に出ている他の札の
 *     行番号がずれ、次に押した 1 手が**別の行を書き換える**(いちばん静かな破壊)。
 * ⚠ だから並びは**新しい回が上**になる。時系列は日付の字で読める。
 */
function materializeRepeat(
  body: string,
  rewrite: { line: number; openLine: string; date: string },
): string | null {
  const made = repeatDoneLine(body, rewrite);
  if (made === null || made.exists) return null;
  made.lines.splice(rewrite.line + 1, 0, made.done);
  return rejoinLines(body, made.lines);
}

/**
 * 🔴 **その回が、既に実体の行になっているか**(二度押しの 2 度目に、嘘の理由を出さないための問い)。
 *
 * 🔑 `materializeRepeat` が `null` を返す理由は 2 つある ── ①行がずれた / 繰り返しの行でない
 *   (本当に「本文が変わっている」)②**同じ回が既に書かれている**(書込の返事の前に 2 度押した。
 *   1 度目で済んでいる)。呼び手が言い分けられるよう、②だけをここで答える。
 *   判定は `materializeRepeat` と**同じ 1 本**(`repeatDoneLine`)── 別に書かない(§7)。
 */
export function isRepeatAlreadyDone(body: string, rewrite: BodyRewrite): boolean {
  if (rewrite.kind !== 'repeat-done') return false;
  return repeatDoneLine(body, rewrite)?.exists === true;
}

/**
 * 「その回」の実体の行を作る。行がずれた / 繰り返しの行でない / 読めない日は `null`。
 * `exists` = 作った字そのものが本文に既に在る。
 */
function repeatDoneLine(
  body: string,
  rewrite: { line: number; openLine: string; date: string },
): { lines: string[]; done: string; exists: boolean } | null {
  const lines = splitLines(body);
  const line = lines[rewrite.line];
  if (line === undefined) return null;
  // 🔴 押した時点の中身と違う行は書かない(`task` と同じ。#1087)
  if (line !== rewrite.openLine) return null;
  const m = TASK_LINE.exec(line);
  if (m === null) return null;
  if (hiddenTaskMask(lines)[rewrite.line] === true) return null; // 読む側が読まない行(#1087)
  const found = readLineDate(line);
  // ⚠ 繰り返しの行でなければ**何もしない** ── 普通の項目は `kind: 'task'` の仕事
  if (found === null || found.repeat === null) return null;
  // ⚠ 読めない日は書かない(当てずっぽうの日付を本文へ残さない)
  if (!isScheduleDate(rewrite.date)) return null;
  /**
   * ⚠ 記法だけ**その日の単日**へ差し替える(刻みは落とす ── 実体の行が
   *   また繰り返したら、回が無限に増える)。⚠ 時刻は**持ち越す**
   *   (`14:00 毎週` の回は 14:00 の予定である)。
   */
  const swapped =
    line.slice(0, found.start) +
    // 🔴 時刻の幅も持ち越す(#855 段 C′。`14:00..15:00 毎週` の回は 14:00〜15:00 の予定)
    formatLineDate(rewrite.date, found.time, null, null, undefined, found.timeEnd, found.allDay) +
    line.slice(found.end);
  /**
   * ⚠ 印の位置は**元の行**で数えてよい ── 記法は必ず `[ ]` より後ろに在るので、
   *   差し替えても前置きの長さは 1 バイトも動かない。
   */
  const at = m[1]!.length + 1; // `[` の次
  const done = swapped.slice(0, at) + 'x' + swapped.slice(at + 1);
  /**
   * 🔴 **同じ行が既に在るなら増やさない**(押しっぱなし / 二度押しの相打ち)。
   * ⚠ 判定は**作った字そのもの**で見る ── 二度押しは同じ規則の行から
   *   同じ日を作るので、生まれる字は 1 バイトまで同じである(だから当たる)。
   */
  return { lines, done, exists: lines.includes(done) };
}

/**
 * 🔴 **繰り返しの「その回だけ」を別の日へ動かす**(#855 決4)。
 *
 * 🔑 作りは `materializeRepeat` と**同じ形**(規則の行は触らず、下に 1 本増やす)。
 *   違うのは**書く日**と**振替が付くこと**、そして**印を押さないこと**である。
 *
 * ⚠ **同じ日へ落としたら何もしない** ── `null` を返す(本文を書き換えて
 *   更新日時だけ動かさない。`adopt-images` と同じ作法)。
 * ⚠ **同じ行が既に在るなら増やさない**(二度落としの相打ち)── 判定は
 *   **作った字そのもの**で見る(`materializeRepeat` と同じ理由)。
 */
function moveRepeatOccurrence(
  body: string,
  rewrite: {
    line: number;
    openLine: string;
    from: string;
    to: string;
    time?: string;
    timeEnd?: string | null;
  },
): string | null {
  const lines = splitLines(body);
  const line = lines[rewrite.line];
  if (line === undefined) return null;
  // 🔴 掴んだ時点の中身と違う行は書かない(`task` と同じ。#1087)
  if (line !== rewrite.openLine) return null;
  if (!TASK_LINE.test(line)) return null;
  if (hiddenTaskMask(lines)[rewrite.line] === true) return null; // 読む側が読まない行(#1087)
  const found = readLineDate(line);
  // ⚠ 繰り返しの行でなければ**何もしない**(普通の項目は `kind: 'line-date'` の仕事)
  if (found === null || found.repeat === null) return null;
  // ⚠ 読めない日は書かない(当てずっぽうの日付を本文へ残さない)
  if (!isScheduleDate(rewrite.from) || !isScheduleDate(rewrite.to)) return null;
  // 🔴 その回の時刻(#855 段 B-1)。渡されたときだけ規則の時刻を上書きする
  const time = rewrite.time === undefined ? found.time : rewrite.time;
  const timeEnd = rewrite.time === undefined ? found.timeEnd : (rewrite.timeEnd ?? null);
  // 🔑 日も時刻も動いていないなら書かない(同じ日でも時刻が動けば、その回の行を増やす)
  if (rewrite.from === rewrite.to && time === found.time && timeEnd === found.timeEnd) return null;
  /**
   * ⚠ 記法を**落とした日の単日 + 振替**へ差し替える(刻みは落とす ── 増えた行が
   *   また繰り返したら回が無限に増える)。⚠ 時刻は**持ち越す**
   *   (`14:00 毎週` の回は 14:00 の予定である)。
   */
  const moved =
    line.slice(0, found.start) +
    // 🔴 時刻の幅も持ち越す(#855 段 C′)
    formatLineDate(rewrite.to, time, null, null, rewrite.from, timeEnd, found.allDay) +
    line.slice(found.end);
  if (lines.includes(moved)) return null;
  lines.splice(rewrite.line + 1, 0, moved);
  return rejoinLines(body, lines);
}

/** その行がチェック項目か(呼び側の事前判定用)。 */
export function isTaskLine(body: string, line: number): boolean {
  const lineText = getLine(body, line);
  if (lineText === undefined || !TASK_LINE.test(lineText)) return false;
  // 🔴 読む側が読まない行は項目ではない(#1087)
  return hiddenTaskMask(splitLines(body))[line] !== true;
}

/**
 * 🔴 **書きかけの本文のチェック項目を 1 つ切り替える**(台帳 #1852 I2 / 依頼 78-1。推薦 B)。
 *
 * ⚠ 保存済みのノートへ書く `kind: 'task'` と**同じ 1 本**(読む側が読まない行・印の 1 文字だけ・字下げを触らない)。
 *   違うのは行き先だけで、書くのは**画面の下書き**(`openLine` は下書き自身の同じ行なので、一致の検査は常に通る)。
 * @param line 本文の行番号(0 始まり。frontmatter を含む側)
 * @returns 切り替えた本文。その行がチェック項目でなければ `null`(当てずっぽうで別の行を書き換えない)
 */
export function flipTaskInDraft(body: string, line: number): string | null {
  const openLine = bodyLineAt(body, line);
  if (openLine === null) return null;
  return applyBodyRewrite(body, { kind: 'task', line, openLine });
}


/**
 * 🔴 **表のセルを 1 つ書き換える**(#418 段①)。
 *
 * 🔑 **その行だけを読み直して、そのセルの範囲だけを差し替える。**
 *   行を組み直さないので、触っていないセルは 1 バイトも動かない。
 *
 * ⚠ **断る条件**(`null` を返す ── `kind: 'task'` と同じ作法で、
 *   当てずっぽうで別の行を書き換えない):
 *   - その行が無い
 *   - その行が**表の行として読めない**(空行など)
 *   - その行が**次の行へ続いている**(引用が閉じていない = またがる行)
 *   - **そのセルが無い**(列が足りない)── 黙って足さない。列を増やすのは別の操作である
 *   - 書き換えても**同じ字**になる(呼び側が「書かない」を選べる)
 */
/**
 * 🔴 **markdown の表の升 1 つを差し替える**(#708 段④)。
 *
 * 🔑 **触る所だけを触る** ── 升の原文の範囲(`mdCellSpan`)だけを splice するので、
 *   同じ行の他の升も、余白も、1 バイトも動かない(`csv-cell` と同じ作法)。
 * 🔴 **書き戻すときに `|` を逃がし直す** ── 読み手(markdown-it)は升の原文から
 *   **`\|` の逃がしだけ外して**渡してくる(実測:`a\|b` → `a|b`)ので、そのまま
 *   書き戻すと**升の中の `|` が列の区切りとして読まれ、表がずれる**。
 *   ⚠ 逃がす規則は `gfmCellText` の 1 本を借りる(§7)── ここに 2 本目を書かない。
 */
function rewriteMdCell(
  lines: string[],
  rewrite: { line: number; col: number; value: string },
  eol = '\n',
): string | null {
  /**
   * 🔑 **門は `mdCellSpanAt` の 1 本だけ**(#747)。⚠ ここに 2 本目を書かない ──
   *   直す前は焼く側が `mdCellSpan` だけ、書く側がここで `mdTableAt` + 区切り行と
   *   **数が違って**おり、引用の中の表は**押せるのに書けなかった**。
   */
  const span = mdCellSpanAt(mdCellGate(lines), rewrite.line, rewrite.col);
  if (span === null) return null;
  const line = lines[rewrite.line];
  if (line === undefined) return null;
  const next = gfmCellText(rewrite.value);
  // ⚠ 同じ字なら書かない(呼び側が「書かない」を選べる ── `csv-cell` と同じ)
  if (line.slice(span.start, span.end) === next) return null;
  /**
   * 🔴 **升の末尾が `\` で、すぐ後ろが列の区切り `|` なら、間に空白を 1 つ挟む**(#1087)。
   *   markdown-it は `\|` を「逃がした `|`」と読むので、余白なしの表(`|a|b|`)で `a\` を書くと
   *   `|a\|b|` になり、**隣の升と 1 つに繋がる**。`\\|` も同じに読まれる(実測)── 末尾の `\` の数に依らない。
   *   空白は升の字に入らない(読み手は両端を詰める。`x\ |` は `x\` と描かれる ── 実測)。
   */
  const tail = next.endsWith('\\') && line[span.end] === '|' ? ' ' : '';
  const written = line.slice(0, span.start) + next + tail + line.slice(span.end);
  /**
   * 🔴 **先頭の `|` を省いた行の 1 列目は、書いた字が行の頭になる**(#1087 B-1)。
   *   `x | y` の `x` に `- x` / `# 見出し` / `1. x` / `::: ` / 囲みの柵 / 4 字下げ / 空白だけ / 空を書くと、
   *   その行が箇条書き・見出し・囲み・空行になり、**表がそこで切れて下の行が表から外れる**
   *   (先頭の `|` がある行では起きない ── 頭は `|` で、書いた字は行の頭にならない)。
   * 🔑 だから**書いた後も同じ表の同じ升の数か**を引き直して見て、崩れるときだけ行の頭に `| ` を足す
   *   (画面の表の見た目は変わらない)。⚠ それ以外の行・升は今どおり 1 字も変えない。
   */
  if (rewrite.col === 0 && !keepsTable(lines, rewrite.line, written)) {
    const q = quotePrefix(line).length;
    const piped = written.slice(0, q) + '| ' + written.slice(q);
    if (keepsTable(lines, rewrite.line, piped)) {
      lines[rewrite.line] = piped;
      return lines.join(eol);
    }
  }
  lines[rewrite.line] = written;
  return lines.join(eol);
}

/** その行の升の数(`mdCellSpan` が返す数 ── 書き戻しが見る升と同じ数え方)。 */
function mdCellCount(line: string): number {
  let n = 0;
  while (mdCellSpan(line, n) !== null) n += 1;
  return n;
}

/** 行を `replacement` に替えた後も、その行が**同じ表の、同じ升の数の行**のままか(B-1 の門)。 */
function keepsTable(lines: readonly string[], at: number, replacement: string): boolean {
  const after = lines.slice();
  after[at] = replacement;
  const b = mdTableAt(lines.join('\n'), at);
  const a = mdTableAt(after.join('\n'), at);
  if (b === null || a === null) return false;
  return mdCellCount(replacement) === mdCellCount(lines[at] ?? '');
}

function rewriteCsvCell(
  body: string,
  rewrite: { line: number; openLine: string; col: number; value: string },
): string | null {
  const lines = splitLines(body);
  const line = lines[rewrite.line];
  if (line === undefined) return null;
  // 🔴 升を開いた時点の中身と違う行は書かない(別の窓が行を追加して、同じ番号が別の行を指す形。`task` と同じ。#1087)
  if (line !== rewrite.openLine) return null;
  const eol = detectEol(body);
  const table = csvTableAt(body, rewrite.line);
  /**
   * 🔴 **markdown の表の升も、同じ口で打てる**(#708 段④)。
   *
   * ⚠ csv の囲みの中でなければ、**markdown の表かどうか**を原文から引き直す ──
   *   「どんな行も表の行として読める」ので、`tableAt` を通さずに `|` で割ると
   *   **段落の 1 行を表として書き換える**(`csvTableAt` の註記と同じ罠)。
   * ⚠ **区切りの行(`|---|`)は触らない** ── そこを書き換えると表が表でなくなる。
   * ⚠ 升の数が見出しより少ない行では、読み手が**原文を持たない空の升**で埋める ──
   *   そこは `mdCellSpan` が `null` を返すので、無い物を書き換えない。
   */
  if (table === null) return rewriteMdCell(lines, rewrite, eol);
  const { delimiter } = table;
  /**
   * 🔴 **引用の前置きは升ではない**(#775)── `> 品名,数` の `> ` を剥がしてから
   *   csv として読み、書き戻すときに**そのまま付け直す**(前置きは 1 文字も動かない)。
   *
   * ⚠ 剥がす段数は**囲みが居る深さ**であって、行ごとに数え直すのではない ──
   *   素の ` ```csv ` の中に書いた `> a,b` は、読み手も **`> a`** を 1 つ目の升として
   *   渡してくる(実測 2026-09-07)。行ごとに数えると、そこを升の字として食う。
   * ⚠ 段が足りない行は**この囲みの中身ではない**ので断る(`quoteLead` が `null`)。
   */
  const lead = quoteLead(line, table.quote);
  if (lead === null) return null;
  const head = line.slice(0, lead);
  const text = line.slice(lead);
  /**
   * 🔑 **升の切り方は `cellsOf` の 1 本**(#780 で寄せた)── ⚠ 直す前はここに
   *   同じ処理が書き写されており、**片方だけ直す**と静かに食い違う(§7)。
   */
  const spans = csvRowSpans(text, delimiter);
  if (spans === null) return null; // またがっている行(そこへ書くと次の行を巻き込む)
  const next = csvEscapeField(rewrite.value, delimiter);
  const span = spans[rewrite.col];
  if (span === undefined) {
    /**
     * 🔴 **原文に無い升にも打てる**(#780。user 裁定 2026-09-07「押したら打てる」)。
     *
     * ⚠ 読み手は**見出しの列数ぶんに詰め物をして**升を並べるので、升の数が足りない行や
     *   空行にも**押せる印が焼かれる**。直す前はそこを断っていたので、
     *   「**押せる → 打てる → 消える**」だった(実測 2026-09-07:9 升のうち 2 升)。
     * 🔑 だから**足りない区切りを補って書く** ── `1` の 3 列目に `x` なら `1,,x`。
     *   行を追加したときにできる空の升と**同じ動き**になる。
     * ⚠ **表の幅を超える依頼は断る** ── 焼く側は幅までしか升を出さないので、
     *   それを超えるのは「別の窓から来た古い依頼」である。
     * ⚠ **空を書いても原文は変わらない**ので断る(「同じ字なら書かない」と同じ向き)。
     */
    if (!Number.isInteger(rewrite.col) || rewrite.col < 0) return null;
    if (rewrite.col >= csvTableWidth(lines, table)) return null;
    if (next === '') return null;
    // ⚠ いまの区切りの数は `len - 1`(空行は 0)── そこから `col` 個まで足す
    const gap = delimiter.repeat(rewrite.col - Math.max(spans.length - 1, 0));
    lines[rewrite.line] = head + text + gap + next;
    return lines.join(eol);
  }
  // ⚠ 範囲は**前置きを剥がした字**の中の位置なので、書き戻しも `text` の上で行う
  if (text.slice(span.start, span.end) === next) return null;
  lines[rewrite.line] = head + text.slice(0, span.start) + next + text.slice(span.end);
  return lines.join(eol);
}

/**
 * 🔴 **その 1 行の升の範囲**(#780)。⚠ **空行は「升 0 個」**である。
 *
 * ⚠ `parseCsv('')` は `null` を返す ── それを「読めない行」と読むと、
 *   **空行の升が永久に打てない**(読み手は詰め物で升を並べているのに)。
 * 🔑 「読めない」(`null` = またがっている)と「升が 0 個」を**分ける**のがここの仕事。
 */
function csvRowSpans(
  text: string,
  delimiter: string,
): Array<{ start: number; end: number }> | null {
  return text === '' ? [] : cellsOf(text, delimiter);
}

/**
 * 🔴 **その表の幅**(#780)── 読み手が升を並べる数。
 *
 * 🔑 **読み手と同じ数え方**にする ── `rowsToHtml` は「全部の行のうち**いちばん
 *   多い升の数**」を幅にして、足りない行を詰め物で埋める。だから同じ物を
 *   **囲みの中身をまとめて**読んで数える(行ごとに数えると詰め物の分を落とす)。
 * ⚠ 前置き(引用)は剥がしてから渡す ── 読み手が受け取るのはその形である。
 */
function csvTableWidth(
  lines: readonly string[],
  table: { first: number; last: number; delimiter: string; quote: number },
): number {
  const body: string[] = [];
  for (let i = table.first; i <= table.last && i < lines.length; i += 1) {
    const l = lines[i];
    if (l === undefined) continue;
    const lead = quoteLead(l, table.quote);
    if (lead === null) continue;
    body.push(l.slice(lead));
  }
  const rows = parseCsv(body.join('\n'), table.delimiter);
  return rows === null ? 0 : rows.reduce((max, r) => Math.max(max, r.length), 0);
}

/**
 * 🔴 **表の形を変える**(#708 段②)── markdown の表 ⇄ csv の囲み。
 *
 * 🔑 **その表の行範囲だけを差し替える**(`csv-shape` と同じ作法)── 範囲も升も
 *   `table-convert.ts` が原文から引くので、同じノートの**別の表は 1 バイトも動かない**。
 *
 * ⚠ **断る条件**(`null` を返す ── 当てずっぽうで別の行を書き換えない):
 *   - その行に表が無い(押した後に別の窓が本文を動かした)
 *   - **もうその形**である(押した時点とは別の本文になっている)
 *   - **式 / 升の中の改行**が在って markdown にできない(`tableConvertRefusal`)
 *   - 組み立てが空(升が 1 つも無い)
 */
function rewriteTableFormat(
  body: string,
  rewrite: { line: number; openLine: string; to: TableFormat; header?: boolean },
): string | null {
  // 🔴 押した時点の中身と違う行は書かない(別の窓が行を追加して、同じ番号が別の表を指す形。`task` と同じ。#1087)
  if (splitLines(body)[rewrite.line] !== rewrite.openLine) return null;
  // 🔴 1 行目を見出しにする / やめる(#1662 3)── 形は変えず、囲みの旗だけを書く
  if (rewrite.header !== undefined) return rewriteTableHeader(body, rewrite.line, rewrite.header);
  const at = tableAt(body, rewrite.line);
  if (at === null) return null;
  if (tableConvertRefusal(at, rewrite.to) !== null) return null;
  const text = convertTable(at, rewrite.to);
  if (text === null) return null;
  const lines = splitLines(body);
  /**
   * 🔴 **引用(`>`)の中の表は、前置きを付け直して差し戻す**(#743)。
   *
   * ⚠ `convertTable` が組むのは**前置きの無い字**である(升の中身しか知らない)。
   *   そのまま差し替えると `>` が 1 つも無い行になり、**表が引用から抜け落ちて
   *   地の本文になる**(引用の縦線も板の色も消える ── user は「変な所へ出た」と
   *   しか読めない)。⚠ **升の字は 1 文字も変わらない**ので、升を数える検査では
   *   見えない ── 見えるのは「表が `blockquote` の中に在るか」である。
   * 🔑 付ける字は**読む側が実際に剥がしたもの**(`at.quoteLead`)── ここで
   *   `> ` と `>` と `>> ` を組み直さない(user が書いた書き方をそのまま返す)。
   */
  lines.splice(
    at.start,
    at.end - at.start + 1,
    ...splitLines(text).map((l) => at.quoteLead + l),
  );
  return rejoinLines(body, lines);
}

/**
 * 🔴 **csv の囲みの 1 行目を、見出しにする / 見出しをやめる**(#1662 3。Gemini 裁定 = #1163 依頼 48 の 3 = A)。
 *
 * > user の物語: 新しく作った表は見出し無し。1 行目に「品名,単価」と打っても見出しにならず、並べ替えも出ない。
 * > 見出しにするには編集で ` noheader` を消すしか無かった。
 *
 * 🔑 **書き換えるのは囲みの開き行の旗(`noheader`)1 語だけ** ── 升の中身・ほかの旗(`csv-render` など)は 1 バイトも動かない。
 * ⚠ 旗の読み方は `isHeaderDisabled` と同じ(1 語目は種類、2 語目から旗、大小文字は問わない)。
 * ⚠ 返す `null` は「当てずっぽうで書かない」: csv の囲みでない / もうその状態 / 開き行が読めない。
 */
function rewriteTableHeader(body: string, line: number, header: boolean): string | null {
  const at = tableAt(body, line);
  if (at === null || at.format !== 'csv') return null;
  if ((at.rows[0]?.head === true) === header) return null;
  const lines = splitLines(body);
  const open = (lines[at.start] ?? '').slice(at.quoteLead.length);
  const m = /^(\s*(?:`{3,}|~{3,})\s*)(\S+)(.*)$/.exec(open);
  if (m === null) return null;
  const rest = (m[3] ?? '').split(/\s+/).filter((t) => t !== '');
  const flags = header ? rest.filter((t) => t.toLowerCase() !== 'noheader') : [...rest, 'noheader'];
  lines[at.start] = at.quoteLead + (m[1] ?? '') + (m[2] ?? '') + flags.map((t) => ` ${t}`).join('');
  return rejoinLines(body, lines);
}

/**
 * 🔴 **その行を含む表の囲みを引く**(#418 段①)。表の中でなければ `null`。
 *
 * ⚠ **どんな行も CSV の 1 行として読めてしまう** ── だから「この行が csv の
 *   囲みの**中身**に在るか」を先に確かめないと、**囲みの見出しの行**
 *   (` ```csv-render noheader `)そのものを書き換えられる
 *   (実際、最初に書いたときは書き換えられた)。
 * 🔑 囲みの切り方も見出しの読み方も**既に在るもの**を通す(§7)──
 *   `scanContainers` と `parseRenderableFence`。ここに 2 本目を書かない。
 * ⚠ 区切り字も**呼び手に決めさせない** ── tsv / psv の表をカンマで
 *   組み直して壊す道を残さない。
 */
function csvTableAt(
  body: string,
  line: number,
): { first: number; last: number; delimiter: string; quote: number } | null {
  /**
   * 🔴 **入れ子の深さを問わない**(#743)。⚠ 直す前は `scanContainers` の
   *   **最上位しか見ていなかった**ので、`:::` の板の中の ` ```csv ` は
   *   **升を押せるのに書けなかった**(打った字が消え、起きていない理由が出る)。
   * 🔴 **引用(`>`)の中も同じ**(#775)── 走査が引用へ降りるようになったので、
   *   `> ```csv ` の中身もここに出る。⚠ そのぶん **`quote` を持ち帰る**:
   *   中身の行は前置きを剥がしてから読む(すぐ下の `rewriteCsvCell`)。
   */
  const fence = containerAtLine(fencesBelowFrontmatter(body), line);
  if (fence === null || line <= fence.start) return null;
  /**
   * 🔴 **閉じが来ていない囲みは、末尾までが中身である**(#775)。
   *
   * ⚠ 直す前は閉じの有無に関わらず `end - 1` にしていた。素の本文では
   *   末尾の空行が**閉じの代わりになって偶然当たっていた**ので気づけなかったが、
   *   実測(2026-09-07)で 2 つの形が割れていた ── ①`\n` で終わらない本文
   *   (` ```csv\na,b `)の**最後の行**②引用の中の閉じない囲み
   *   (`> ```csv\n> a,b `)。どちらも**押せるのに書けない**(打った字が消える)。
   */
  const last = fence.open ? fence.end : fence.end - 1;
  if (line > last) return null;
  const parsed = parseRenderableFence(fence.name);
  if (parsed === null) return null;
  const delimiter = (DELIMITER as Record<string, string | undefined>)[parsed.lang];
  if (delimiter === undefined) return null;
  // ⚠ 中身は**見出しの次から閉じの手前まで**(閉じが無い囲みは末尾まで)
  return { first: fence.start + 1, last, delimiter, quote: fence.quote };
}

/**
 * 🔴 **表の行・列を追加する / 消す**(#418 段①)。
 *
 * 🔑 **触る所だけを触る** ── 行を追加するのは 1 行の挿入、列は各行の
 *   **そのセルの範囲**の surgery で済ませる。組み直すと、触っていないセルの
 *   `\"a\"` が `a` になるなど**字面が黙って変わる**。
 * ⚠ **またがっている行が 1 つでもあれば、列の操作は丸ごと断る** ──
 *   半分だけ当てると、表の形が行ごとに食い違う(いちばん直しにくい壊れ方)。
 */
function rewriteCsvShape(
  body: string,
  rewrite: { line: number; openLine: string; col: number; what: 'row' | 'col'; mode: 'add' | 'remove' },
): string | null {
  const r = csvShapeResult(body, rewrite);
  return typeof r === 'string' ? r : null;
}

/** 断った理由(本文の字と混ざらないよう、字ではなく形で返す)。 */
interface CsvShapeRefused {
  readonly refused: 'last-row' | 'last-col';
}

/**
 * 🔴 **書き換えを断った理由を、利用者の言葉で返す**(#1087 の見直し 2026-10-13)。
 * ⚠ `applyBodyRewrite` の `null` は「本文が変わって行番号がずれた」と「最後の 1 行 / 1 列は消せない」の
 *   両方だった ── 呼び側は前者の字(「本文が変わっているため反映できませんでした」)しか出せず、
 *   最後の行の × を押した人に**在りもしない食い違い**を探させていた。
 * @returns 理由がはっきりしている断りの字。分からなければ `null`(呼び側の今までの字のまま)
 */
export function bodyRewriteRefusal(body: string, rewrite: BodyRewrite): string | null {
  if (rewrite.kind === 'speakers-fix') return '本文に「## 話者」の一覧が見つからないため、話者を直せませんでした(開き直してください)';
  if (rewrite.kind === 'widget-state' && rewrite.state !== null) {
    const r = upsertWidgetStateBlock(body, rewrite.widgetId, rewrite.state);
    return r.ok ? null : r.reason;
  }
  if (rewrite.kind !== 'csv-shape') return null;
  const r = csvShapeResult(body, rewrite);
  if (r === null || typeof r === 'string') return null;
  return r.refused === 'last-row' ? '最後の 1 行は消せません' : '最後の 1 列は消せません';
}

/** `rewriteCsvShape` の中身。書けたら新しい本文、断ったら理由、当たらなければ `null`。 */
/**
 * 🔴 **表の中の式の升を、行・列の足し引きに合わせて書き換える**(#1163 依頼 371)。
 * ⚠ 式の行番号は「表の中身の何行目か」── 1 行が 1 本の行でない表(升の中に改行がある)は、行の番号と
 *   表の行がずれるので**ずらさない**(読めない物を当て推量で書き換えない)。
 * ⚠ 書き換えるのは名前が変わった式の升だけ ── 他の升の字は 1 バイトも動かさない。
 */
function shiftTableFormulas(
  lines: string[],
  rows: readonly number[],
  textOf: (at: number) => string | null,
  lead: (at: number) => number,
  delimiter: string,
  axis: 'row' | 'col',
  at: number,
  delta: 1 | -1,
): void {
  const texts = rows.map((r) => textOf(r) ?? '');
  /**
   * ⚠ 1 行 = 1 本の行でなければ止める(升の中の改行)。
   * 🔴 **末尾の空行は数えない**(着地前レビュー 🔴1)── `parseCsv` は末尾の空行を捨てるが、`rows` は空行も数える(#780)。
   *   数えると、末尾に空行がある表で**いつも食い違って**、式が黙ってずれなかった。
   */
  let trailing = 0;
  while (trailing < texts.length && texts[texts.length - 1 - trailing]!.trim() === '') trailing += 1;
  if ((parseCsv(texts.join('\n'), delimiter) ?? []).length !== rows.length - trailing) return;
  rows.forEach((lineNo, i) => {
    const text = texts[i]!;
    if (!text.includes('=')) return;
    const spans = csvRowSpans(text, delimiter);
    if (spans === null) return;
    let next = text;
    // 右から当てる(左の位置がずれない)
    for (let k = spans.length - 1; k >= 0; k -= 1) {
      const { start, end } = spans[k]!;
      const raw = text.slice(start, end);
      const value = parseCsv(raw, delimiter)?.[0]?.[0] ?? raw;
      if (!isFormula(value)) continue;
      const shifted = shiftFormulaRefs(value, axis, at, delta);
      if (shifted === value) continue;
      next = next.slice(0, start) + csvEscapeField(shifted, delimiter) + next.slice(end);
    }
    if (next !== text) lines[lineNo] = lines[lineNo]!.slice(0, lead(lineNo)) + next;
  });
}

function csvShapeResult(
  body: string,
  rewrite: { line: number; openLine: string; col: number; what: 'row' | 'col'; mode: 'add' | 'remove' },
): string | CsvShapeRefused | null {
  const table = csvTableAt(body, rewrite.line);
  if (table === null) {
    /**
     * 🔴 **`|` で書いた表の行・列**(#1662 6)── csv の囲みでなければ markdown の表として当てる。
     * 押した時点の中身と違う行は書かない(下の csv と同じ門)。
     */
    if (splitLines(body)[rewrite.line] !== rewrite.openLine) return null;
    const md = mdTableShape(body, rewrite);
    if (md === null) return null;
    return 'refused' in md ? md : rejoinLines(body, md.lines);
  }
  const lines = splitLines(body);
  // 🔴 押した時点の中身と違う行は書かない(別の窓が行を追加して、同じ番号が別の行を指す形。`csv-cell` と同じ。#1087)
  if (lines[rewrite.line] !== rewrite.openLine) return null;
  const eol = detectEol(body);
  /**
   * 🔴 **引用の前置きを剥がしてから読む**(#775)── `rewriteCsvCell` と同じ作法。
   * ⚠ 剥がさずに `trim()` すると、引用の中の**空の行**(`>`)が「空でない」と読まれ、
   *   表の行として数えられる。
   * @returns 中身(前置きを剥がした字)。段が足りない行は `null`(この表の行ではない)
   */
  const textOf = (at: number): string | null => {
    const l = lines[at];
    if (l === undefined) return null;
    const lead = quoteLead(l, table.quote);
    return lead === null ? null : l.slice(lead);
  };
  /**
   * 表の中身の行。
   *
   * 🔴 **空行も行として数える**(#780。user 裁定 2026-09-07)── 読み手は空行にも
   *   **行を 1 本描いて、行の ＋ × を焼く**ので、数えないと dead click になる
   *   (実測 2026-09-07:押しても何も起きない)。
   * ⚠ 段が足りない行(引用の深さ違い)だけは**この表の行ではない**ので外す。
   */
  const rows: number[] = [];
  for (let i = table.first; i <= table.last && i < lines.length; i += 1) {
    if (textOf(i) !== null) rows.push(i);
  }
  if (!rows.includes(rewrite.line)) return null;
  /** 前置きの字数(⚠ `rows` に居る行だけに使う = 剥がせた行なので `null` にならない)。 */
  const lead = (at: number): number => quoteLead(lines[at]!, table.quote)!;
  /**
   * 🔴 **式の升の名前を、足す / 消す行・列に合わせてずらす**(#1163 依頼 371、案 A)── 先に当てる
   *   (行の数は変わらないので、下の行・列の座標はそのまま使える)。
   */
  if (!(rewrite.mode === 'remove' && ((rewrite.what === 'row' && rows.length <= 1) || (rewrite.what === 'col' && csvTableWidth(lines, table) <= 1)))) {
    const rowIndex = rows.indexOf(rewrite.line);
    const axis = rewrite.what;
    const at = rewrite.mode === 'add' ? (axis === 'row' ? rowIndex + 1 : rewrite.col + 1) : axis === 'row' ? rowIndex : rewrite.col;
    shiftTableFormulas(lines, rows, textOf, lead, table.delimiter, axis, at, rewrite.mode === 'add' ? 1 : -1);
  }

  if (rewrite.what === 'row') {
    if (rewrite.mode === 'remove') {
      // ⚠ **最後の 1 行は消さない**(表ごと消えて CSV の原文に放り出される)
      if (rows.length <= 1) return { refused: 'last-row' };
      lines.splice(rewrite.line, 1);
      return lines.join(eol);
    }
    // 足すのは**押した行の下**。⚠ 幅は押した行に揃える(でこぼこにしない)
    // ⚠ 空行から足したら**空行**が入る(「押した行に揃える」の素直な帰結。#780)
    const cells = csvRowSpans(textOf(rewrite.line)!, table.delimiter);
    if (cells === null) return null;
    /**
     * ⚠ **足す行にも同じ前置きを付ける**(#775)── 付けないと引用の外へ落ちて、
     *   囲みがそこで閉じる(表が真っ二つになる)。
     */
    const prefix = lines[rewrite.line]!.slice(0, lead(rewrite.line));
    /**
     * ⚠ **空行から足したら空行**(#780)── `cells.length` が 0 のとき `- 1` は **-1** で、
     *   `repeat(-1)` は例外を投げる(実測 2026-09-07:`RangeError: Invalid count value`)。
     * 🔑 0 で止める ── 区切りが 0 個 = 空の行が入る(「押した行に揃える」の素直な帰結)。
     */
    lines.splice(rewrite.line + 1, 0, prefix + table.delimiter.repeat(Math.max(cells.length - 1, 0)));
    return lines.join(eol);
  }

  /**
   * ── 列は**全部の行**を触る。まず全行が読めることを確かめてから当てる。
   *
   * 🔴 **その列を持たない行は飛ばす**(#780)。⚠ 直す前は「1 行でも持っていなければ
   *   丸ごと断る」だったので、**升の数が足りない行が 1 本あるだけで列の ＋ × が
   *   全部死んで**いた(実測 2026-09-07:10 個中 5 個が dead click)。
   * 🔑 飛ばすのであって**埋めない** ── 埋めると「触っていないセルの字は 1 バイトも
   *   動かない」(この file の既存の不変量)が壊れる。
   * ⚠ **またがっている行は今までどおり丸ごと断る** ── 半分だけ当てると、表の形が
   *   行ごとに食い違う(いちばん直しにくい壊れ方)。「読めない」と「持っていない」を
   *   混ぜないのが肝である。
   */
  const parsed: Array<{ at: number; spans: Array<{ start: number; end: number }> }> = [];
  for (const at of rows) {
    const spans = csvRowSpans(textOf(at)!, table.delimiter);
    if (spans === null) return null;
    if (spans[rewrite.col] === undefined) continue;
    parsed.push({ at, spans });
  }
  // ⚠ 押した列を 1 行も持っていなければ、当てる先が無い(押せる印も焼かれていない)
  if (parsed.length === 0) return null;
  /**
   * ⚠ **最後の 1 列は消さない**(消すと表そのものが消えて、CSV の原文に放り出される)。
   *
   * 🔴 **数えるのは「表の幅」である**(#780)。⚠ 直す前は「**どれか 1 行でも升が
   *   1 つしかなければ断る**」だったので、3 列の表に**升が 1 つの行が 1 本**
   *   在るだけで列を消せなかった ── 註記が言っているのは「**表**そのものが
   *   消える」ことなので、行ごとに数えるのは的が違う。
   * 🔑 幅が 1 なら断る / それより広ければ、升の足りない行は**空の行になるだけ**
   *   (空の行は #780 で打てるようになったので、行き止まりにならない)。
   */
  if (rewrite.mode === 'remove' && csvTableWidth(lines, table) <= 1) return { refused: 'last-col' };
  for (const { at, spans } of parsed) {
    const line = lines[at]!;
    // ⚠ 範囲は**前置きを剥がした字**の中の位置 ── 前置きのぶんだけずらして当てる
    const off = lead(at);
    const span = spans[rewrite.col]!;
    if (rewrite.mode === 'add') {
      // 押した列の**右**へ空のセルを 1 つ
      lines[at] = line.slice(0, off + span.end) + table.delimiter + line.slice(off + span.end);
    } else {
      /**
       * ⚠ 区切り字も 1 つ連れて消す ── 最後の列なら**左側**の区切り字を消す。
       * 🔴 **升が 1 つしかない行では、升だけ消して空にする**(#780)。
       *   ⚠ 直す前はここで `spans[-1]` を読んで**例外を投げて**いた
       *   (幅の門が先に断っていたので届いていなかっただけである)。
       */
      const cut =
        rewrite.col + 1 < spans.length
          ? { start: span.start, end: spans[rewrite.col + 1]!.start }
          : rewrite.col > 0
            ? { start: spans[rewrite.col - 1]!.end, end: span.end }
            : { start: span.start, end: span.end };
      lines[at] = line.slice(0, off + cut.start) + line.slice(off + cut.end);
    }
  }
  return lines.join(eol);
}

/**
 * その 1 行のセルの範囲。⚠ **1 行として閉じていなければ `null`**
 * (次の行へまたがっている ── そこへ書くと次の行まで巻き込む)。
 */
function cellsOf(
  line: string,
  delimiter: string,
): Array<{ start: number; end: number }> | null {
  /**
   * 🔴 **空白だけの行(tsv の `\t` / `\t\t`)は、区切りで割って升を返す**(#1087 A-3)。
   *   `parseCsv` は**ブロック全体が空白だけ**のとき `null` を返す(表を 0 行に畳む用途)ので、
   *   1 行だけ渡す `cellsOf` では「読めない行」に化け、**押せる印が出ているのに打てず、
   *   列の ＋ × も行の ＋ も全部断られていた**。空白だけの行に引用符は在りえないので、割るだけで足りる。
   */
  if (line.trim() === '') {
    const spans: Array<{ start: number; end: number }> = [];
    let from = 0;
    for (;;) {
      const at = line.indexOf(delimiter, from);
      if (at === -1) break;
      spans.push({ start: from, end: at });
      from = at + delimiter.length;
    }
    spans.push({ start: from, end: line.length });
    return spans;
  }
  const out: CsvPositions = { cellSpans: [] };
  const rows = parseCsv(line, delimiter, out);
  /**
   * 🔴 **`""` だけの行は、空の升 1 つ**(#1087 A-3)。`parseCsv` は末尾の `['']` の行を捨てる
   *   (表を 0 行に畳む用途 ── 変えない)ので、1 列の表の空の行が `null` になっていた。
   */
  if (rows === null && out.unterminated !== true && /^\s*""\s*$/.test(line)) {
    return [{ start: 0, end: line.length }];
  }
  if (rows === null || rows.length !== 1 || out.unterminated === true) return null;
  const spans = out.cellSpans?.[0];
  if (spans === undefined || spans.length !== rows[0]!.length) return null;
  return spans;
}
