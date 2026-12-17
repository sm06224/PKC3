/**
 * filer view の最小核(P3-7b): breadcrumb + explorer table の read-only ビュー。
 *
 * - scope = 選択が folder ならそれ / 最近傍祖先 folder / root(PKC2 と同じ)
 * - 一覧は scope 直下(root scope なら正準親なし)を entryOrder 順で
 * - folder click = その folder を選択(= scope が移る)、非 folder click = 選択
 *   (SELECT_ENTRY 1 本 ── scope と selection を別 state にしない。PKC2 で
 *   両者を混ぜた結果 lastFilerScopeLid という補助状態が要った教訓は、
 *   「scope は selection の純関数」に振り切ることで回避する)
 * - relation 作成 UI / subset profile(表示レンズ)/ DnD は持ち込まない
 *
 * 差分規律: scope・一覧内容が変わったときだけ table を作り直す。選択だけの
 * 変化(scope 不変)は data-pkc-selected の属性 patch のみ(P3-7b review #2 ──
 * 15k 平置き root で選択 1 クリック = 60,009 createElement の反例を封鎖)。
 * 🔑 一覧が変わったときも、表と**変わっていない行の node は持ち越す**(#1087。keyed 行再利用)。
 * 直す前は平置き container の root scope(= 全 entry)で 1 件足すだけで全行を作り直し、
 * 5,700 件で 2.7 秒・renderer が約 +185〜190 MB 膨らんでいた(`docs/development/long-list-add-2026-10.md`)。
 */
import type { EntryMeta, Relation } from '@core/model/entry-meta';
import { TAG_INPUT_FIELDS, type AppState, type TagInputField } from '@adapter/state/app-state';
import { filerFlattenNow, filerRowOptions } from '@adapter/state/list-view-options';
// ⚠ `resolveCanonicalParents` / `listMoveTargets` は #813(2026-09-09)で
//    「居場所」のプルダウンを外したときに、この面から要らなくなった ──
//    どちらも `move-to-folder`(探して選ぶ窓)と D&D の側で生きている
import { getAncestorFolders, listSiblings } from '@features/relation/tree';
import { CRUMB_INPUT_FIELD, captureCrumbInput, restoreCrumbInput } from './crumb-path-input';
import { stampChanges } from '@features/relation/meta-stamps';
import { filerRows, flatParentNames } from '@features/relation/filer-list';
import { syncReasonOf, syncScopeMark } from './sync-scope-mark';
import {
  SMART_ARCHETYPE,
  SMART_FIELDS,
  SMART_LABEL_OPTIONS,
  isSmartEmpty,
  smartFieldValue,
  type SmartField,
} from '@features/smart/smart-spec';
import { ARCHETYPE_LABELS, archetypeLabel } from '@features/flavor/archetype-label';
import { normalizeQuery } from '@features/filter/title-filter';
// 🔑 種別の呼び名は **1 本**(P8 段⑲)── かつてここだけ独自表を持ち、
//    同じノートがフォルダ画面では「シート」、他の全画面では「表」と出ていた
// ⚠ 日付の切り方は `features/datetime/stored-date` が正本(情報列・一覧の行と共有)。
//    ここに 3 つ目の parse を置いていたので寄せた(規則は 1 つ ── CLAUDE.md)
import { formatListUpdated, listDayStamp, formatStoredDate, formatStoredStamp } from '@features/datetime/stored-date';
import { ARCHETYPE_ICONS, iconButton, iconSpan, markIconOnly, markVariant, menuCaret } from './icons';
// 🔑 空のときの「次の一手」の部品(#722 P2-13。かつては一覧タブと 2 か所で組まない形で共有していた)
import { emptyStartActions } from './empty-start';
import { paintRowMark } from './selection-mark';
import { buildPressedButton } from './choice-buttons';
import { chordHint } from './shortcut-hint';
import { watchBarStick } from './bar-stick';
import { appKeymap, type KeymapStore } from './keymap';
import { commandQueryOf } from '@features/palette/command-query';
import { noteLabelHint } from '@features/note-label';
import { SMART_COLLECTING, SMART_FAILED } from './smart-status';
import { setTipTitle } from './tooltip';

/**
 * 🔴 **行がこれより多いとき、表を格子で組む**(#1087。CSS の `data-pkc-grid` の規則)。
 * 画面の外の行を `content-visibility` で組まずに済ませる ── `<tr>` には効かないので格子にする。
 * ⚠ 少ない行は今までの表のまま(費用が小さく、罫線が畳まれる表の 0.5px 単位の見た目を変えない)。
 * 🔑 平置きの 3,000 件で「選ぶ」が 237〜250ms、100 行なら数 ms ── 境は費用が見え始める手前に置く。
 */
export const GRID_ROW_THRESHOLD = 300;
/**
 * 🔴 **格子のとき、行を 50 行ずつの `<tbody>` に分ける**(#1087)。
 * ⚠ 行ごとに `content-visibility: auto` を付けると、ブラウザは**行の数だけ**見張りを張り、
 *   描くたびに全部を判定する ── 3,000 件で本文を 200 字打つと、その判定だけで約 1.2 秒だった
 *   (実測。一覧を隠すと消え、行の指定を外すと逆に倍になる)。塊ごとに付けると判定は 60 個で済み、
 *   約 25 ms になった(同じ手順の A/B)。
 * ⚠ 画面の外の塊は行を組まない(`applyChunks`)。ブラウザ内検索(Ctrl+F)が画面の外の行を見つけられるよう、
 *   組まない塊には題名だけの軽い行(`hidden="until-found"`)を置き、当たったら `beforematch` でその塊を組む。
 *   `hidden="until-found"` に対応しないブラウザでは、全部の塊に行を組む(この 50 行の塊 + `content-visibility` のまま)。
 */
export const ROW_CHUNK = 50;
/**
 * 🔴 **見えている範囲の前後にどれだけ組んでおくか**(px)。半塊(25 行)── 速く送っても空の塊が見えにくく、
 * 組む行は 3 塊(150 行)前後に収まる。
 */
export const WINDOW_PAD_PX = 650;
/** 位置が読めないとき(まだ配置されていない・高さ 0 の面)に先頭から組む塊の数。 */
const FALLBACK_CHUNKS = 3;
/**
 * 🔴 **組まれていない行を、組んでから引く口**(`mountFilerRow`)の事象名と受け渡し。
 * binder(↑↓・先頭/末尾・頁送り)と「開いている行を見える所へ送る」が使う ── 描画器の中身を知らずに、
 * 表の要素へ事象を撃つだけで済ませる(binder が描画器を握らない作り)。
 */
export const FILER_MOUNT_EVENT = 'pkc-filer-mount';
export interface FilerMountRequest {
  lid: string;
  row: HTMLElement | null;
}
/** 格子の行の高さ(CSS の 26px と同じ)── 塊の仮の高さに使う。 */
const GRID_ROW_PX = 26;


/** 🔴 選択操作の行が「タグ」を開いている印(#1982 ③-c)。 */
export const BULK_TAG_MODE_ATTR = 'data-pkc-tag-mode';
/** 見えない字だけで持つ案内(行の `title` にも同じ字を置く)の印。 */
export const HINT_ONLY_ATTR = 'data-pkc-hint-only';
/** スマートフォルダの中に居るときの説明(全文。行には短く出し、これは `title`)。 */
export const SMART_CREATE_REFUSAL = 'スマートフォルダは条件で集まる場所なので、中には新しく作りません。ルートかふつうのフォルダを開いてから作ってください';
/**
 * 🔴 **スマートフォルダの中に居るときの、行の短い字**(#2129)。⚠ 断りの字(「ここには作れません」)にしない ──
 * 作った直後はこの中に入るので、作れたのに「作れなかった」と読まれていた。落ち着いた説明にし、注意の色も付けない。
 */
export const SMART_INSIDE_NOTE = '条件で集まるフォルダ(新しく作るのはルートかふつうのフォルダ)';

export class FilerRenderer {
  private readonly region: HTMLElement;
  private readonly rows = new Map<string, HTMLTableRowElement>();
  /**
   * 🔴 **表と行の node は、作り直さずに持ち越す**(#1087。5,700 件で「1 件足す」と 2.7 秒・
   * 約 +185〜190 MB の一時増だった ── 全行を作り直していたため)。
   * ⚠ `rowSigs` は**行が出している材料**の指紋(`rowSignature`)── 同じなら node をそのまま使う。
   */
  private table: HTMLTableElement | null = null;
  private tbody: HTMLTableSectionElement | null = null;
  /** 行の塊(先頭は `tbody`)。格子でないときは 1 つだけ。 */
  private chunks: HTMLTableSectionElement[] = [];
  /**
   * 🔴 **画面に見えている塊だけ、行を組む**(#1087 台帳④ の残り。格子のときだけ)。
   * 一覧は `list`(順序つきの材料。メモリに全件)と `pos`(lid → 位置。「いま表に出している物」の判定にも使う)を
   * 持ち、DOM に行を持つのは `mounted` の塊だけ ── 3,000 件でも組む行は 150 行前後で、
   * 組んでいない塊は**行と同じ高さの空の塊**(`data-pkc-chunk-empty`)で、スクロールの長さを変えない。
   * ⚠ `this.rows` は「組まれている行」。**「表に出ている物」は `pos`** ── 取り違えると、画面の外の印が
   *   「出ていない」扱いになって帯の数が嘘をつく。
   */
  private list: readonly EntryMeta[] = [];
  private parentNames: ReadonlyMap<string, string> = new Map();
  private readonly pos = new Map<string, number>();
  private mounted = new Set<number>();
  private chunkSize = 1;
  private grid = false;
  /** 直近の描画の state(スクロールで塊を組み足すとき、選択・印・名前の打ち替えを合わせるのに使う)。 */
  private curState: AppState | null = null;
  private scroller: HTMLElement | null = null;
  private scrollPending = false;
  /** 最後に読んだ「見えている塊の範囲」。 */
  private hint: [number, number] | null = null;
  /** 印刷の間は全部の塊を組む(紙には全行が出る)。 */
  private printAll = false;
  /**
   * 🔴 **掴んでいる行**(ドラッグ元)。その塊は外さない ── 掴んだまま下端で自動スクロールして行が DOM から外れると、
   * ドラッグ元の要素が無くなって `dragend` が届かず、ドラッグが終わらない(印も落とし先の光も残る)。
   */
  private dragLid: string | null = null;
  private readonly onDragStart = (ev: Event): void => {
    const t = ev.target;
    this.dragLid = t instanceof Element ? (t.closest('[data-pkc-entry]')?.getAttribute('data-pkc-entry') ?? null) : null;
  };
  private readonly onDragEnd = (): void => {
    if (this.dragLid === null) return;
    this.dragLid = null;
    this.syncWindow();
  };
  private readonly onBeforePrint = (): void => {
    this.printAll = true;
    if (this.grid && this.curState !== null) this.applyChunks(this.wantedChunks(this.curState, false), this.curState);
  };
  private readonly onAfterPrint = (): void => {
    this.printAll = false;
    this.syncWindow();
  };
  /**
   * ブラウザ内検索が、組んでいない塊の題名に一致した ── その塊を組む。
   * 🔴 **軽い行は、ここでは外さない**。ブラウザは `beforematch` の後で「一致した場所」へスクロールし、その位置に選択を張る
   * (軽い行の中の文字)。いま外すと、その一致が消えて、次の「次を検索」が別の場所へ飛ぶ。外すのは、本物の行へ選択を張り直した後
   * (`settleMatch`。ブラウザのスクロールが済んだ次の描画の前)。
   */
  private readonly keepFind = new Set<number>();
  private readonly onBeforeMatch = (ev: Event): void => {
    const target = ev.target;
    if (!(target instanceof Element)) return;
    const chunk = target.closest('tbody');
    const at = chunk === null ? -1 : this.chunks.indexOf(chunk as HTMLTableSectionElement);
    const state = this.curState;
    if (at < 0 || state === null) return;
    this.keepFind.add(at);
    const want = new Set(this.mounted);
    want.add(at);
    this.applyChunks(want, state);
    const win = this.region.ownerDocument.defaultView;
    if (win === null) this.settleMatch(at);
    else win.requestAnimationFrame(() => this.settleMatch(at));
  };

  /**
   * 検索の一致を、軽い行から本物の行へ移す: 一致した字を含む題名の行を探して見える所へ送り、選択をその字へ張り直してから、
   * 軽い行を外す。⚠ 選択が取れない・題名が見つからない環境でも、軽い行は外す(場所を取らない・二重に当たらない)。
   */
  private settleMatch(at: number): void {
    const chunk = this.chunks[at];
    this.keepFind.delete(at);
    if (chunk === undefined) return;
    const blob = chunk.querySelector(':scope > tr[data-pkc-chunk-find]');
    const doc = this.region.ownerDocument;
    const sel = doc.defaultView?.getSelection?.() ?? null;
    // ⚠ `Selection.toString()` は描画された字だけ(軽い行は高さ 0 ── 実ブラウザで '' が返る)。範囲の字そのものを読む
    const q = sel === null || sel.rangeCount === 0 ? '' : sel.getRangeAt(0).toString();
    if (sel !== null && q.trim() !== '') {
      for (const td of chunk.querySelectorAll('tr[data-pkc-entry] [data-pkc-field="title"]')) {
        const node = [...td.childNodes].reverse().find((n): n is Text => n.nodeType === 3);
        const from = node === undefined ? -1 : node.data.indexOf(q);
        if (node === undefined || from < 0) continue;
        const row = td.closest('tr');
        if (row !== null && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'center' });
        try {
          const r = doc.createRange();
          r.setStart(node, from);
          r.setEnd(node, from + q.length);
          sel.removeAllRanges();
          sel.addRange(r);
        } catch {
          /* 選択を張れない環境 ── 行へ送るところまでで足りる */
        }
        break;
      }
    }
    blob?.remove();
  }
  private readonly onScroll = (): void => {
    if (!this.grid || this.scrollPending) return;
    this.scrollPending = true;
    const win = this.region.ownerDocument.defaultView;
    const run = (): void => {
      this.scrollPending = false;
      this.syncWindow();
    };
    if (win === null) run();
    else win.requestAnimationFrame(run);
  };
  private readonly onMountRequest = (ev: Event): void => {
    const req = (ev as CustomEvent<FilerMountRequest>).detail;
    req.row = this.mountRow(req.lid);
  };
  private readonly rowSigs = new Map<string, string>();
  private lastMetas: ReadonlyMap<string, EntryMeta> | null = null;
  /**
   * 画面に出る材料の指紋(参照ではなく内容)。⚠ **この面が実際に描くものだけ**を
   * 入れる ── 描かないものを入れると、また「変わっていないのに作り直す」に戻る。
   * ⚠ 逆に**描くものを入れ忘れると古い値が残る** ── 行が出しているのは
   *   `lid` / `title` / `archetype` / 更新日(`MM/DD` に丸めた形)である。
   */
  private lastSignature: string | null = null;
  /** 日付だけの指紋。⚠ 本体の指紋と**別に**持つ(混ぜると建て直しに戻る ── #270)。 */
  private lastDates: string | null = null;
  /**
   * 日付の字の控え(生の `updatedAt` → 画面の字。#1087)。⚠ 検索で打つたびに `reconcileRows` が全行の
   *   指紋を作り、そのたびに 3,000 件の日付を読み直していた(実測で 1 字あたりの JS の最大項目の 1 つ)。
   *   年が変わったら、または件数の 2 倍を超えて古い値が溜まったら捨てる(`dual-filer.ts` と同じ作法)。
   */
  private dateText = new Map<string, string>();
  private dateTextYear = 0;
  /** 控えの上限の目安(`render` の入口で件数を入れる)。 */
  private metaCount = 0;

  private listDate(raw: string | null | undefined, dayStamp: number): string {
    if (raw === null || raw === undefined || raw === '') return formatListUpdated(raw, dayStamp);
    if (this.dateTextYear !== dayStamp || this.dateText.size > this.metaCount * 2 + 64) {
      this.dateText.clear();
      this.dateTextYear = dayStamp;
    }
    let text = this.dateText.get(raw);
    if (text === undefined) {
      text = formatListUpdated(raw, dayStamp);
      this.dateText.set(raw, text);
    }
    return text;
  }

  private dateMemo: { metas: ReadonlyMap<string, EntryMeta>; dayStamp: number; sig: string } | null = null;
  private lastRelations: readonly Relation[] | null = null;
  private lastSelected: string | null = null;
  private lastScopeLid: string | null = null;
  /** 名前を打ち替えている行(#215)。⚠ 指紋に入れる ── 入れないと入力欄が出ない。 */
  private lastRenaming: string | null = null;
  /** 焦点と全選択を当て終えた名前の打ち替え(1 回だけ当てる ── 打っている最中に選び直さない)。 */
  private renameFocused: string | null = null;
  /** 印(複数選択)の指紋。⚠ 参照ではなく**中身**で見る(配列は毎回作り直される)。 */
  private lastMarks = '';
  /** ⚠ 絞り込みも指紋の一部(review M-3 ── 絞り込み中にファイラだけ全件出ていた)。 */
  private lastFilter: string | null = null;
  private lastKinds: ReadonlySet<string> | null = null;
  /** 🔴 色ラベルの絞りと表の写し(#1982 段 4)。指紋に入れないと、色を付けても絞っても描き直さない。 */
  private lastLabelFilter: number | null = null;
  private lastLabels: ReadonlyMap<string, number> | null = null;
  private lastSyncScope: AppState['syncScope'] = null;
  /** ⚠ 並び順と本文検索の当たりも指紋(着地前レビュー 3 ── 入れないと死んだ操作子になる)。 */
  private lastSort: AppState['entrySort'] | null = null;
  /** 「最近開いた順」の材料の写し(依頼 274 / 334)。変わったときだけ並べ直す。 */
  private lastOpenedShown: AppState['openedAtShown'] | null = null;
  /** ⚠ 向きも指紋(2 ペイン側で実際に踏んだ ── 同型なのでこちらも入れる)。 */
  private lastSortDesc: boolean | null = null;
  /**
   * 🔴 **「中まで全部出す」も指紋**(#813 段②)── 入れないと、押しても表が描き直されない
   * (`filerRows` へ渡しているのに指紋に入れ忘れた、の再演 ── 並び順・種類の絞りと同じ型)。
   */
  private lastFlatten: boolean | null = null;
  private lastHits: AppState['searchHits'] = null;
  /** 🔴 当たりは state の別の場所で変わる(#421 段①)── 指紋に入れる。 */
  private lastSmartHits: AppState['smartHits'] | null = null;
  /** ゴミ箱 panel の断面(参照比較 ── P5b で指紋に加わった次元)。 */
  private lastTrash: AppState['trashPanel'] = null;
  /** 居場所を変える帯の器(中身は選択が変わるたびに差し替える)。 */
  private moveBar: HTMLElement | null = null;
  /** 帯を貼り付けてよい高さかの観測(組み直すたびに付け替える)。 */
  private stopBarStick: (() => void) | null = null;
  /**
   * 🔴 選択操作の行が「タグ」を開いているか(#1982 ③-c)。⚠ 行は state が動くたびに組み直すので、開いた事実をここで運ぶ
   *   (`captureBarInputs` が DOM の印から読む)。選んでいる物が無くなったら閉じる。
   */
  private bulkTagMode = false;
  /** 「タグ」を開いた選択(印の lid を並べた鍵)。違う選択になったら閉じる。 */
  private bulkTagFor = '';
  /** 帯の組み直しをまたいで運ぶ、打ちかけの字と焦点(`captureBarInputs`)。 */
  private keptBar: {
    values: ReadonlyMap<string, string>;
    focused: string | null;
    caret: number | null;
  } | null = null;
  /**
   * 🔴 欄へ戻した「入らなかった字」そのもの(欄ごと。#640 案 A)。
   * ⚠ 欄の字が**これと同じか空**のときだけ書き換える ── 違えば user が打っている
   *   (奪い返さない)。スマートフォルダの条件は 1 タグずつ断られて来るので、
   *   2 つ目が届いた時点の欄には**こちらが書いた 1 つ目**が在る ── それは打ちかけではない。
   */
  private paintedRefused: Record<TagInputField, string> = { 'smart-cond': '', 'bulk-tag': '' };

  constructor(
    region: HTMLElement,
    /**
     * 🔴 **近道の鍵を引く割当**(#1254 §3 改善 B)。⚠ **末尾に足す**(位置引数で渡している呼び手を
     *   動かさない)。
     */
    private readonly keymap: KeymapStore = appKeymap,
  ) {
    this.region = region;
    /**
     * 🔴 **割当を変えたら、いま出ている一言の鍵も書き直す**(組み直しを待たない)。
     * ⚠ 一言は「中まで全部出す」を入れている間だけ在る ── 帯は指紋が動くまで組み直されないので、
     *   ここで直さないと、鍵を変えた直後だけ**古い鍵の綴り**が残る(画面が嘘をつく)。
     */
    this.keymap.onChange(() => this.paintRecentHint());
    // 🔑 組まれていない行を組んでから引く口(`mountFilerRow`)── 器に付けるので、表を作り直しても外れない
    this.region.addEventListener(FILER_MOUNT_EVENT, this.onMountRequest);
    this.region.addEventListener('beforematch', this.onBeforeMatch);
    this.region.addEventListener('dragstart', this.onDragStart);
    // 終わりは文書で受ける(落とし先が表の外でも・要素が外れた後でも拾う)
    this.region.ownerDocument.addEventListener('dragend', this.onDragEnd);
    this.region.ownerDocument.addEventListener('drop', this.onDragEnd);
    const win = this.region.ownerDocument.defaultView;
    win?.addEventListener('beforeprint', this.onBeforePrint);
    win?.addEventListener('afterprint', this.onAfterPrint);
  }

  /**
   * 🔴 **「最近開いたノートへは <鍵>(または探す欄の左の時計のボタン)」の字**(#1254 §3 改善 B)。⚠ 鍵の綴りは**割当の表から引く**
   *   (`chordHint`。直書きすると、user が鍵を変えた日に嘘になる)。割当が 1 つも無ければ `null`
   *   ── 呼び手は**一言ごと出さない**(嘘の鍵を書かない)。
   */
  private recentHintText(): string | null {
    const chord = chordHint('open-recent', this.keymap);
    return chord === null ? null : `最近開いたノートへは ${chord}(または探す欄の左の時計のボタン)`;
  }

  /** いま出ている一言の鍵を、いまの割当へ書き直す(無ければ一言ごと外す)。 */
  private paintRecentHint(): void {
    const group = this.region.querySelector<HTMLElement>('[data-pkc-field="filer-flatten-group"]');
    if (group === null) return;
    const text = this.recentHintText();
    const cur = group.querySelector<HTMLElement>('[data-pkc-field="filer-flatten-recent"]');
    if (text === null) {
      cur?.remove();
      return;
    }
    if (cur !== null) {
      if (cur.textContent !== text) cur.textContent = text;
      return;
    }
    group.insertBefore(this.buildRecentHint(text), group.firstElementChild);
  }

  private buildRecentHint(text: string): HTMLElement {
    const recent = document.createElement('span');
    recent.setAttribute('data-pkc-field', 'filer-flatten-recent');
    recent.textContent = text;
    return recent;
  }

  /**
   * 🔴 **フォルダ整理の導線**(2026-08-05、user 報告
   * 「フォルダ整理のための導線がない」)。直す前は、フォルダは**作れるのに
   * 中身を入れる手段が画面のどこにも無く**、永久に空だった。
   *
   * 形は **1 本の帯**にする(行ごとにボタンを生やさない):
   *   - 行ごとに置くと、平置き 15k 件の root で 15k 個の `<select>` を作ることになる
   *   - フォルダ自身を選ぶと scope がその中へ移る(= 行が一覧から消える)ので、
   *     行に付けた操作では**フォルダ自身を動かせない**
   * 「いま選んでいるものの居場所」を**いつも同じ場所**に出す
   * (user 指示 2026-08-03「同じものが常に同じ場所にある」)。
   */
  /**
   * 印(複数選択)だけを塗り直す(#240 段②)。
   * ⚠ 表を組み直さない**速い経路**でも呼ぶ ── 呼ばないと `Ctrl` クリックで
   * state だけ動いて画面が追いつかない。
   */
  private paintMarks(state: AppState): void {
    const marked = new Set(state.selection);
    for (const [lid, tr] of this.rows) {
      paintRowMark(tr, marked.has(lid));
    }
    this.lastMarks = state.selection.join(' ');
  }

  /**
   * 🔴 **スマートフォルダの帯**(#421 段①)── 何で絞っているか / いくつ当たったか /
   * 条件を足す・外す口。
   *
   * ⚠ **条件が効いている場所に条件を出す** ── 右の列(情報)に置くと、
   *   中に入った瞬間に「選んでいるもの」は**子のノート**になり、条件が消える。
   * ⚠ **「0 件」と「まだ集めていない」と「集められない」を区別する** ──
   *   潰すと user は「壊れている」か「条件が悪い」かを見分けられない。
   */
  /**
   * 🔴 **列で引く条件の選択肢**(#421 段②)。⚠ 一覧はここ 1 か所 ──
   *   画面に出す語と `smart-spec` が読む綴りが食い違うと、
   *   **選べるのに 1 件も集まらない**入れ物ができる(理由は画面に出ない)。
   * ⚠ 日数は**よく使う候補だけ**を出す ── 任意の日数は本文に直接書けば効く
   *   (`smart-updated: 45d`)。マニュアルにそう書く。
   */
  private static readonly SMART_FIELD_UI: Readonly<
    Record<
      SmartField,
      {
        label: string;
        /**
         * 🔴 **`null` = 選ぶのではなく打つ**(#421 段③ の「語」)。
         * ⚠ 選択肢を空配列にしない ── 空の `<select>` は**選べない口**として
         *   画面に出てしまい、押しても何も起きない(dead click)。
         */
        options: readonly (readonly [string, string])[] | null;
        placeholder?: string;
      }
    >
  > = {
    kind: {
      label: '種類',
      options: [['', '指定しない'], ...ARCHETYPE_LABELS.map((p) => [p[0], p[1]] as const)],
    },
    updated: {
      label: '更新',
      options: [
        ['', '指定しない'],
        ['7d', '7 日以内'],
        ['30d', '30 日以内'],
        ['90d', '90 日以内'],
        ['365d', '1 年以内'],
      ],
    },
    created: {
      label: '作成',
      options: [
        ['', '指定しない'],
        ['7d', '7 日以内'],
        ['30d', '30 日以内'],
        ['90d', '90 日以内'],
        ['365d', '1 年以内'],
      ],
    },
    /**
     * 🔴 **語で絞る**(#421 段③)。⚠ 当てるのは**探す欄と同じ規則**
     *   (`planSearch` ── 3 文字以上は索引、2 文字以下は総当たり)なので、
     *   「探して出るのに集まらない」は起きない。
     * ⚠ **`change` で撃つ**(Enter / 欄から出たとき)── 1 文字ごとに撃つと、
     *   打っている最中の語が**その入れ物の本文へ何度も書かれる**。
     */
    text: {
      label: '語',
      options: null,
      placeholder: '題名か本文にある語',
    },
    /**
     * 🔴 **チェック項目で絞る**(#421 段④)。
     * ⚠ **画面の字は「チェック項目」**(内部の `task` を出さない)。
     * 🔑 「ある / 無い」の**両方**を出す ── 片方だけだと「全部済んだノート」を
     *   集められない(片道の操作を作らない)。
     */
    tasks: {
      label: 'チェック',
      options: [
        ['', '指定しない'],
        ['true', '項目がある'],
        ['false', '項目が無い'],
      ],
    },
    openTasks: {
      label: '未処理',
      options: [
        ['', '指定しない'],
        ['true', '未処理がある'],
        ['false', '全部済んでいる'],
      ],
    },
    /**
     * 🔴 **色ラベルで絞る**(#1982 段 4)。⚠ 選択肢の字は色のボタン・行の右クリックと同じ名前(`NOTE_LABEL_NAMES`)。
     * 🔑 「指定しない」を選べば外れる(片道にしない)。
     */
    label: {
      label: '色',
      options: [['', '指定しない'], ...SMART_LABEL_OPTIONS],
    },
    dated: {
      label: '日付',
      // ⚠ **「日付が付いている」と書かない** ── 列に入るのは先頭の `date:` だけで、
      //   本文の行に書く `@2026-08-25` は入らない(「付いているのに集まらない」を作らない)
      options: [
        ['', '指定しない'],
        ['true', '先頭に書いてある'],
        ['false', '書いていない'],
      ],
    },
  };

  private renderSmartBar(host: HTMLElement, state: AppState, scope: EntryMeta): void {
    const bar = document.createElement('div');
    bar.setAttribute('data-pkc-field', 'smart-bar');
    const hit = state.smartHits.get(scope.lid) ?? null;

    const label = document.createElement('span');
    label.setAttribute('data-pkc-field', 'smart-why');
    // 🔴 この 2 つの字は 2 ペインと同じ 1 本(`smart-status.ts`。台帳 #1852 N1 / 依頼 322 A)
    if (hit === null) label.textContent = SMART_COLLECTING;
    else if (hit.failed) label.textContent = SMART_FAILED;
    else if (isSmartEmpty(hit.spec))
      label.textContent = '条件を選んでください(まだ何も集めません)';
    else {
      // ⚠ **上限で切ったことを言う** ── 黙って切ると「これで全部」と読まれる
      const shown = hit.lids.length;
      const more = hit.total > shown ? `(${hit.total} 件中 ${shown} 件を出しています)` : '';
      label.textContent = `${hit.total} 件${more}`;
    }
    bar.append(label);
    /**
     * 🔴 **本文に書いたのに読めなかった条件を言う**(依頼 85-9)。⚠ 全部読めなかったときは上の字が
     * 「条件を選んでください」になるので、書いたのに無いことにならないよう、**別の 1 行**で理由を添える。
     */
    if (hit !== null && !hit.failed && (hit.unreadable ?? 0) > 0) {
      const unread = document.createElement('span');
      unread.setAttribute('data-pkc-field', 'smart-unread');
      unread.textContent = `本文の条件のうち ${String(hit.unreadable)} 個が読めていません(書き方はマニュアルの「スマートフォルダの条件」)`;
      bar.append(unread);
    }

    // 🔴 条件のタグ ── **1 つずつ外せる**(置けるなら外せる)
    for (const tag of hit?.spec.tags ?? []) {
      const chip = document.createElement('span');
      chip.setAttribute('data-pkc-region', 'smart-cond');
      const name = document.createElement('span');
      name.textContent = tag;
      const off = document.createElement('button');
      off.type = 'button';
      off.setAttribute('data-pkc-action', 'smart-cond-remove');
      off.setAttribute('data-pkc-tag', tag);
      off.textContent = '×';
      off.title = `条件から「${tag}」を外す`;
      off.setAttribute('aria-label', off.title);
      chip.append(name, off);
      bar.append(chip);
    }

    /**
     * 🔴 **列で引く条件**(#421 段②)── 走査が要らないので、選べばすぐ集まる。
     * ⚠ **札にしないで `<select>` のまま出す** ── 選択肢そのものが
     *   「いま何で絞っているか」を出しているので、札を別に出すと同じ情報が 2 か所になる。
     */
    for (const field of SMART_FIELDS) {
      const ui = FilerRenderer.SMART_FIELD_UI[field];
      const wrap = document.createElement('label');
      wrap.setAttribute('data-pkc-region', 'smart-field');
      const name = document.createElement('span');
      name.textContent = ui.label;
      /**
       * ⚠ **打つ欄も同じ `smart-field` の口を通す**(§7)── action を分けると、
       *   書込の道が 2 本になり、片方だけ集め直しを落とす、が静かに起きる。
       * 🔑 打ちかけの字は `captureBarInputs` が組み直しをまたいで運ぶ
       *   ── `input[data-pkc-field]` を拾うので、この欄も**そのまま守られる**。
       */
      const el =
        ui.options === null
          ? document.createElement('input')
          : document.createElement('select');
      el.setAttribute('data-pkc-field', `smart-${field}`);
      el.setAttribute('data-pkc-action', 'smart-field');
      el.setAttribute('data-pkc-smart-field', field);
      el.setAttribute('aria-label', `${ui.label}で絞る`);
      if (el instanceof HTMLInputElement) {
        el.type = 'text';
        if (ui.placeholder !== undefined) el.placeholder = ui.placeholder;
      } else if (ui.options !== null) {
        for (const [value, text] of ui.options) {
          const opt = document.createElement('option');
          opt.value = value;
          opt.textContent = text;
          el.append(opt);
        }
      }
      el.value = hit === null ? '' : smartFieldValue(hit.spec, field);
      wrap.append(name, el);
      bar.append(wrap);
    }

    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-pkc-field', 'smart-cond');
    /**
     * 🔴 **ここにも候補を出す**(2026-08-29 の動線レビュー)。
     *
     * ⚠ タグを打つ欄は 3 つ在るのに、**この欄だけ候補が出ていなかった** ──
     *   しかもここは**いちばん綴りを間違えてはいけない場所**である
     *   (1 文字違うと 1 件も集まらず、「0 件のスマートフォルダ」として静かに残る)。
     * 🔑 候補の口は情報ペインと**同じ 1 本**(`pkc-tag-candidates`)を使う ──
     *   面ごとに違う候補が出るのを作らない(§7)。
     */
    input.setAttribute('list', 'pkc-tag-candidates');
    input.placeholder = 'タグ';
    input.setAttribute('aria-label', '集める条件にするタグ');
    const add = iconButton('smart-cond-add', '条件に追加');
    add.title =
      '入力したタグが付いたノートを集めます(複数の条件は「全部付いている」で絞ります)。井桁を付けて空白で並べると、まとめて追加できます';
    bar.append(input, add);

    /**
     * 🔴 **中で選んだものを、ここから外せる**(user 指示 2026-08-23「置けるなら外せる」)。
     * ⚠ 落として入れられるのに外せないと、間違えて入れた物を**本文まで開かないと
     *   戻せない**(動線を 1 つ失う)。⚠ 実体は「条件のタグを本文から消す」である。
     */
    const marks = state.selection.filter((lid) => this.pos.has(lid));
    if (marks.length > 0) {
      const evict = document.createElement('button');
      evict.type = 'button';
      evict.setAttribute('data-pkc-action', 'smart-evict');
      evict.textContent = 'ここから外す';
      evict.title = `選んでいる ${marks.length} 件から、この条件のタグを消します`;
      bar.append(evict);
    }
    host.append(bar);
  }

  /**
   * 🔴 **打ちかけの字を、帯の組み直しで捨てない**(2026-08-26。CI の smoke が
   * 2 本落ちて判明 ── 手元では 3/3 緑だった)。
   *
   * この帯は**丸ごと組み直る**(当たりが届いた / 印が変わった)ので、素で消すと
   * **入力欄ごと**捨てることになる。⚠ 「集めています…」の間に条件を打った user は、
   * 走査が返った瞬間に字を失い、**押しても「タグを入力してください」が出るだけ**になる。
   * ⚠ **速い機械では出ない** ── 走査が返るのが打つより先だからである。
   *   だから直す前の症状は「CI だけ落ちる」という**環境差の顔**をしていた。
   *
   * 🔑 **欄ごとに直さない**(§7)── まとめて付けるタグの欄も同じ穴を持つので、
   *   「この帯の入力欄は、組み直しても中身と焦点を保つ」を 1 か所で決める。
   * ⚠ 捕まえるのは**中身が在るときだけ** ── 面を丸ごと組み直す経路では、
   *   ここは**新しい空の器**に対しても呼ばれる(そこで上書きすると、
   *   直前に捕まえた字を空で潰してしまう)。
   */
  private captureBarInputs(): void {
    const host = this.moveBar;
    if (host === null) return;
    const values = new Map<string, string>();
    let focused: string | null = null;
    let caret: number | null = null;
    for (const el of host.querySelectorAll<HTMLInputElement>('input[data-pkc-field]')) {
      const name = el.getAttribute('data-pkc-field') ?? '';
      if (name === '') continue;
      /**
       * 🔴 **字が空でも、焦点は運ぶ**(#1955)。⚠ 空の欄を飛ばすと、欄を押した直後(まだ 1 字も打っていない)に
       *   帯が組み直ると焦点が `body` へ落ち、**そのあと打った字がどこにも入らない**(保存の返事が遅れる負荷時だけ起きる)。
       * ⚠ 値は空でないときだけ運ぶ(新しい空の器に対しても呼ばれるので、空で上書きしない)。
       */
      if (el.value !== '') values.set(name, el.value);
      if (el.ownerDocument.activeElement === el) {
        focused = name;
        caret = el.selectionStart;
      }
    }
    if (values.size > 0 || focused !== null) this.keptBar = { values, focused, caret };
    // 🔴 「タグ」を開いた事実も運ぶ(#1982 ③-c ── `toggle-bulk-tag` は DOM の印だけを付け外しする)
    const bulk = host.querySelector('[data-pkc-field="filer-bulk"]');
    if (bulk !== null) this.bulkTagMode = bulk.hasAttribute(BULK_TAG_MODE_ATTR);
  }

  /**
   * 捕まえた字と焦点を、組み直した欄へ戻す。
   * ⚠ 焦点を当て直すのは**元から焦点が在った欄だけ** ── 無条件に当てると、
   *   別の所を触っている user から焦点を奪う。
   * ⚠ 戻したら**忘れる** ── 持ち越すと、別の場所へ移った後で古い字が甦る。
   */
  private restoreBarInputs(host: HTMLElement): void {
    const kept = this.keptBar;
    this.keptBar = null;
    if (kept === null) return;
    for (const el of host.querySelectorAll<HTMLInputElement>('input[data-pkc-field]')) {
      const was = kept.values.get(el.getAttribute('data-pkc-field') ?? '');
      if (was !== undefined) el.value = was;
      if (el.getAttribute('data-pkc-field') === kept.focused) {
        el.focus();
        if (kept.caret !== null) el.setSelectionRange(kept.caret, kept.caret);
      }
    }
  }

  /**
   * 🔴 **「すべてのフォルダから探す」**(依頼 115-3 / 336)。探す語はそのままで、居場所だけをルートへ戻す。
   * ⚠ 受け手は新しく作らない ── 押した所に `data-pkc-entry` が無い `enter-folder` は「ルートへ」(パンくずの
   *   「ルート」と同じ 1 本)。語を消さないので、ルートで同じ語の当たりがそのまま出る。
   */
  private buildSearchAllButton(): HTMLButtonElement {
    const all = document.createElement('button');
    all.type = 'button';
    all.setAttribute('data-pkc-action', 'enter-folder');
    all.setAttribute('data-pkc-field', 'filer-search-all');
    all.textContent = 'すべてのフォルダから探す';
    all.title = '探す語はそのままで、ルートから下のすべてのフォルダを探します';
    return all;
  }

  private renderMoveBar(state: AppState, scope: EntryMeta | null): void {
    const host = this.moveBar;
    if (!host) return;
    // 🔑 打ちかけの字は組み直しをまたいで運ぶ(`captureBarInputs` の docstring)
    this.captureBarInputs();
    host.textContent = '';
    // 🔑 いま居るのがスマートフォルダなら、いちばん上に条件の帯を出す
    if (scope !== null && scope.archetype === SMART_ARCHETYPE)
      this.renderSmartBar(host, state, scope);

    /**
     * 🔴 **まとめて操作する帯**(#240 段③。user 指示 2026-08-17「まとめて消せない」)。
     *
     * ⚠ **2 件以上のときだけ**出す ── 1 件のときは下の「居場所」の帯と役割が重なる。
     * ⚠ 出すのは**ゴミ箱へ**だけ(完全削除は一括で撃たせない。戻せない操作を
     *   まとめて撃てるようにするのが、いちばん事故が大きい)。
     */
    /**
     * 🔴 **数えるのは「いま表に出ている印」だけ**(着地前レビュー 2)。
     * ⚠ 印は行が見えなくなっても残る(絞り込みで消えた / 別の場所へ移った)ので、
     *    素で数えると**画面に印が 1 つも無いのに「3 件を選んでいます」**が出て、
     *    押すと画面に無い 3 件がゴミ箱へ入る。
     * ⚠ 消す側(`binder` の `delete-selected`)と**同じ規則**である ── 数と対象が
     *    食い違うと、確認の文言が嘘になる。
     */
    const marks = state.selection.filter((lid) => this.pos.has(lid));
    // 🔴 「タグ」を開いたままにするのは**同じ選択の間だけ**(印を付け直したら選択操作へ戻す ── 開いたままだと、
    //   選び直した直後に「ゴミ箱へ」などが隠れて見える)。タグを付けた直後の組み直しでは閉じない
    const marksKey = marks.join('\u0000');
    this.bulkTagMode = this.bulkTagMode && marks.length > 0 && marksKey === this.bulkTagFor;
    this.bulkTagFor = marksKey;
    /**
     * 🔴 **選択操作は 1 行**(#1982 ③-c。user 裁定 2026-11-22)── 0 件 / 1 件 / 2 件以上で中身が替わる行 1 本に、
     *   数・上へ / 下へ・書き出す・ゴミ箱へ・移す・タグ・選択の解除を並べる。⚠ 既存の 3 条件は変えない
     *   (「中まで全部出す」の間は上へ / 下へを出さない / 2 件以上なら出さない / 自分で並べた順でないと押せない)。
     * 🔑 図案だけの小さなボタン(上へ / 下へ / ゴミ箱へ / 移す / 解除)は名前を見えない字と `title` に持つ。
     * 🔑 タグの欄は「タグ ▾」で行の中身を入れ替えて出す(欄 + 付ける + 外す + 戻る)── 行を 2 段にしない。
     * 🔑 案内の文(「選ぶと並べ替えられます」「新しく作るものは『…』に入ります」)は**見えない字 + `title`** へ。
     *   ⚠ スマートフォルダの中に居ることだけは隠さず、この行に短く出す(user 指示 2026-11-22)。字は断りではなく説明(#2129)。
     */
    const row = document.createElement('div');
    row.setAttribute('data-pkc-field', 'filer-action-row');
    const compact = (b: HTMLButtonElement, name: string, title: string): HTMLButtonElement => {
      markIconOnly(b);
      b.setAttribute('aria-label', name);
      b.title = title;
      return b;
    };
    /**
     * 🔴 **1 件を選んでいるときも、タグの欄は出す**(#1087 流れ 29。Gemini 裁定 = #1163 への依頼 29 の Q5)。
     * ⚠ 出すのは**数・タグの欄と付け外し・選択の解除**だけ。ゴミ箱へ移す・フォルダへ移す…は 2 件以上のときだけ
     *   (1 件の移動は行の右クリックと、パンくずの「フォルダへ移す…」が持っている ── 同じ帯に 2 つ目を作らない)。
     */
    let bulk: HTMLElement | null = null;
    if (marks.length >= 1) {
      const multi = marks.length > 1;
      bulk = document.createElement('div');
      bulk.setAttribute('data-pkc-field', 'filer-bulk');
      if (this.bulkTagMode) bulk.setAttribute(BULK_TAG_MODE_ATTR, '');
      const count = document.createElement('span');
      count.setAttribute('data-pkc-field', 'filer-bulk-count');
      count.textContent = `${marks.length} 件`;
      count.title = `${marks.length} 件を選んでいます`;
      /**
       * ⚠ **まとめて消すのはゴミ箱へ**だけ(#240 段③。完全削除は一括で撃たせない ── 戻せない操作をまとめて撃てる
       *   ようにするのが、いちばん事故が大きい)。行き先は画面に在る名前で。
       */
      const del = compact(
        iconButton('delete-selected', 'まとめてゴミ箱へ移す'),
        'まとめてゴミ箱へ移す',
        `まとめてゴミ箱へ移す: 選んでいる ${marks.length} 件をゴミ箱へ入れます(左端の縦のバーのゴミ箱・フォルダの一覧の下のゴミ箱から戻せます)`,
      );
      const clear = compact(iconButton('clear-selection', '選択を解除', 'cancel-edit'), '選択を解除', '選択を解除: 選んでいるものを全部外します');
      /**
       * 🔴 **まとめてタグを付ける / 外す**(#402 ①)。双方向にする(user 指示 2026-08-23「置けるなら外せる」)。
       * 🔑 候補は情報ペインと同じ 1 本(`pkc-tag-candidates`。#494 段②)。
       */
      const tag = document.createElement('input');
      tag.type = 'text';
      tag.setAttribute('data-pkc-field', 'bulk-tag');
      tag.setAttribute('list', 'pkc-tag-candidates');
      tag.placeholder = 'タグ';
      tag.setAttribute('aria-label', 'まとめて付け外しするタグ');
      const add = iconButton('bulk-tag-add', '付ける');
      add.title = `選んでいる ${marks.length} 件の本文に、入力したタグを追加します(井桁を付けて空白で並べると、まとめて追加できます)`;
      const off = iconButton('bulk-tag-remove', '外す');
      off.title = `選んでいる ${marks.length} 件の本文から、入力したタグを消します(井桁を付けて空白で並べると、まとめて外せます)`;
      /**
       * 🔴 **「タグ」「書き出す」はアイコン + 小さな ▾**(#2177 段 2。標準書 §4.2・§5)── 字の「▾」をボタンに書かない。
       *   名前は器の中に残し(`textContent` は「タグ」「書き出す」)、見た目はアイコンと ▾ だけにして行を 1 段に収める。
       */
      const tagToggle = compact(
        iconButton('toggle-bulk-tag', 'タグ'),
        'タグ',
        `タグ: 選んでいる ${marks.length} 件に、タグをまとめて付ける / 外す欄を出します`,
      );
      tagToggle.setAttribute('data-pkc-field', 'bulk-tag-toggle');
      tagToggle.setAttribute('aria-expanded', this.bulkTagMode ? 'true' : 'false');
      tagToggle.append(menuCaret());
      const back = iconButton('toggle-bulk-tag', '戻る', 'phone-back');
      back.setAttribute('data-pkc-field', 'bulk-tag-back');
      back.title = '戻る: タグの欄を閉じて、選択操作に戻ります';
      const tagGroup = document.createElement('span');
      tagGroup.setAttribute('data-pkc-field', 'bulk-tag-group');
      tagGroup.append(tag, add, off, back);
      /**
       * 🔴 **まとめて「移す…」**(#1087 流れ 29 Q4)── 押し先は右クリックの「フォルダへ移す…」と同じ `move-to-folder` 1 本。
       * ⚠ 印の 1 件目を `data-pkc-entry` に持たせる(帯は行の中に居ないので、持たせないと開いているノートへ落ちる)。
       */
      const move = compact(
        // 🔴 名前はパンくず・右クリックと同じ「フォルダへ移す…」(#716: 同じ操作は同じ名前。アイコンだけなので幅は増えない)
        iconButton('move-to-folder', 'フォルダへ移す…'),
        'フォルダへ移す…',
        `フォルダへ移す…: 選んでいる ${marks.length} 件を、別のフォルダへ移します(探して選ぶ小さな画面が開きます)`,
      );
      move.setAttribute('data-pkc-field', 'bulk-move');
      move.setAttribute('data-pkc-entry', marks[0] ?? '');
      /** 🔴 **選んだ N 件だけを書き出す**(#1038 A1)── ボタンは「書き出す ▾」1 つ。字は全件の書き出しと別にする。 */
      const exportMenu = compact(
        iconButton('open-selection-export', '書き出す'),
        '書き出す',
        `書き出す: 選んでいる ${marks.length} 件だけの書き出し方(閲覧用 HTML / バックアップ / PKC3 入り HTML)を選ぶ一覧を出します`,
      );
      exportMenu.setAttribute('data-pkc-field', 'bulk-export-menu');
      exportMenu.setAttribute('aria-haspopup', 'menu');
      exportMenu.append(menuCaret());
      if (multi) bulk.append(count, exportMenu, del, move, tagToggle, clear, tagGroup);
      else bulk.append(count, exportMenu, tagToggle, clear, tagGroup);
      row.append(bulk);
    }

    /**
     * 🔴 **選んでいる間、帯は一覧の下端に貼り付く**(依頼 82-1。Gemini 回答 = B)。帯の場所(一覧の下)は変えない。
     * ⚠ 印が無いときは貼り付けない(並べ替えの案内だけの帯が画面の下に居座らない)。
     */
    host.toggleAttribute('data-pkc-bulk', marks.length >= 1);

    // 🔴 **いま表に出ている物だけ**(印の判定 `marks` と同じく `this.rows` で見る)
    const moving =
      state.selectedLid && this.pos.has(state.selectedLid)
        ? (state.entryMetas.get(state.selectedLid) ?? null)
        : null;
    if (!moving) {
      /**
       * 🔴 **「中まで全部出す」の間は出さない**(#1087 L3)── 選んでも上へ / 下へは出ないので、案内は偽になる。
       * 🔑 #1982 ③-c から見えない字(+ 行の `title`)。行に見える物が何も無ければ行ごと出さない。
       */
      if (!filerFlattenNow(state)) {
        const hint = document.createElement('span');
        hint.setAttribute('data-pkc-field', 'filer-move-empty');
        hint.setAttribute(HINT_ONLY_ATTR, '');
        // ⚠ 「操作が無い」ではなく「**何をすれば出るか**」を書く
        hint.textContent = '動かしたいものを選ぶと、ここで上下に並べ替えられます';
        row.title = hint.textContent;
        row.append(hint);
      }
    } else {
      /**
       * 🔴 **並べ替え**(2026-08-06。user 報告 2-10)── 居場所の帯に置く(行ごとに生やさない)。端では押せなくする。
       * 🔴 **「中まで全部出す」の間は出さない**(#813 段②)/ **2 件以上選んでいる間は出さない**(依頼 82-2)。
       */
      const siblings = listSiblings(moving.lid, state.entryMetas, state.relations);
      const at = siblings.findIndex((m) => m.lid === moving.lid);
      const nudge = document.createElement('span');
      nudge.setAttribute('data-pkc-field', 'order-nudge');
      for (const [dir, text] of [
        ['up', '上へ動かす'],
        ['down', '下へ動かす'],
      ] as const) {
        // 図案は `ACTION_ICONS['move-order-…']` が持つ(表は 1 つ)
        const b = compact(iconButton(`move-order-${dir}`, text), text, text);
        b.setAttribute('data-pkc-entry', moving.lid);
        b.disabled = at < 0 || (dir === 'up' ? at === 0 : at === siblings.length - 1);
        // ⚠ なぜ押せないかを言う(端に居ることは見た目から分からない)
        if (b.disabled) b.title = dir === 'up' ? 'すでに先頭です' : 'すでに末尾です';
        // 🔴 手動の順でないと、動かしても見えない順を黙って書き換える(画面は変わらない)
        if (state.entrySort !== 'manual') {
          b.disabled = true;
          b.title = '並び順が「自分で並べた順」のときだけ動かせます';
        }
        nudge.append(b);
      }
      if (!filerFlattenNow(state) && marks.length < 2) {
        // 数の隣(1 件のとき)に置く ── 選んだ物と動かす物が同じ 1 件であることが行の頭で読める
        const count = bulk?.querySelector('[data-pkc-field="filer-bulk-count"]') ?? null;
        if (count !== null) count.after(nudge);
        else row.prepend(nudge);
      }
    }

    if (scope) {
      // 🔑 **作る先を先に見せる**(押してから探させない)── 新規作成は「いま見ているフォルダ」に入る(binder `create-entry`)
      const where = document.createElement('span');
      where.setAttribute('data-pkc-field', 'filer-create-target');
      if (scope.archetype === SMART_ARCHETYPE) {
        // 🔴 スマートフォルダは条件で集まる場所 ── **隠さず**この行に短く出す(user 指示 2026-11-22)。
        //    ⚠ 字は断り(「ここには作れません」)にせず、注意の色も付けない(#2129 ── 作った直後に入るこの場所で、
        //    作れたのに失敗したと読まれていた)。断るのは中で実際に作ろうとしたときだけ(`createAndEdit` の OP_FAILED)
        where.setAttribute('data-pkc-smart-inside', '');
        where.textContent = SMART_INSIDE_NOTE;
        where.title = SMART_CREATE_REFUSAL;
      } else {
        // 🔑 ふつうのフォルダはパンくず(+ `title`)で足りる ── 見えない字で残す(読み上げ・検索の口は変えない)
        where.setAttribute(HINT_ONLY_ATTR, '');
        where.textContent = `新しく作るものは「${scope.title}」に入ります`;
        if (row.title === '') row.title = where.textContent;
      }
      row.append(where);
    }
    // 見える物が 1 つも無ければ行ごと出さない(見えない字だけの空の行を置かない)
    row.hidden = ![...row.children].some((c) => !c.hasAttribute(HINT_ONLY_ATTR));
    host.append(row);
    this.restoreBarInputs(host);
    // ⚠ 組み直した直後にも当てる ── 断りが届いた回に欄が無かった(帯が出る前)形を拾う
    this.paintRefusedTags(state);
  }

  /**
   * 行の**並びと中身**の指紋。⚠ 日付は**入れない**(下の `dateSignature` が持つ)。
   *
   * 🔴 **日付を混ぜると、日付が入っただけで表を丸ごと建て直す**(#270 の真因)。
   * `CREATE_ENTRY` は `updatedAt: null` を置き、実時刻を刻むのは worker なので、
   * ノートを作った直後に **`ENTRY_STAMPED` という非同期の ack** が届いて
   * `''` → `MM/DD` と変わる ── それだけで `region.textContent = ''` が走っていた。
   *
   * ⚠ 実ブラウザで測った実害(`organize` spec 全体 × 30 回。trail を採取):
   *   - **2 回** 押下ごと奪われ、`dragstart` しか出ない(`dragover` も `drop` も来ない)
   *   - **約 3 回** 落とせてはいるが、**狙った行が動いていて**別の所へ入る
   *   どちらも「掴もうとしている手の下で表が作り直される」ことから来る。
   * 🔑 だから**日付だけの変化では建て直さない** ── セルの字を差し替える(`patchDates`)。
   */
  private metaSignatureNow(state: AppState): string {
    /**
     * 🔑 **違うのが時刻だけなら、前の指紋をそのまま使う**(#1087)。指紋は `lid` / 題名 / 種類 / 並びだけで
     * 作る(時刻は入れない)ので、`stampChanges` が `null` でなければ全件を回さなくても同じ文字列になる。
     * ⚠ `lastMetas` と `lastSignature` は対で進む(下の控えの更新を見よ)── 控えが無い最初の回は全件で作る。
     */
    // 🔴 「更新」順のときは**生の更新日時が並びを決める**ので、時刻だけの違いでも前の指紋を使い回さない(#1087)
    if (
      state.entrySort !== 'updated' &&
      this.lastMetas !== null &&
      this.lastSignature !== null &&
      stampChanges(this.lastMetas, state.entryMetas) !== null
    )
      return this.lastSignature;
    return this.metaSignature(state);
  }

  private metaSignature(state: AppState): string {
    // ⚠ 区切りは **NUL のエスケープ**(`\u0000`)── 題名には現れない文字なので
    //    「題名の途中が次の項目に見える」取り違えが起きない。
    //    🔴 生バイトで埋めない(`tests/repo-hygiene.test.ts` が機械的に止める)
    const SEP = '\u0000';
    const parts: string[] = [];
    for (const m of state.entryMetas.values()) {
      // ⚠ **並び順も材料**(2026-08-22)── 直す前は指紋に無く、「並べ替えると
      //    日付も変わる」ことに**間接的に頼って**建て直していた。日付を外した
      //    瞬間に上へ/下へが 1 バイトも描き直さなくなる(回帰 test が捕まえた)
      const row = [m.lid, m.title, m.archetype, String(m.entryOrder)];
      // 🔴 並び順の鍵になる列は、その順で並べているときだけ指紋に入れる(#1087)。
      //    「更新」は生の日時(日付の字は MM/DD に丸まるので同じ日の更新を見落とす)/「大きさ」は文字数
      if (state.entrySort === 'updated') row.push(m.updatedAt ?? '');
      else if (state.entrySort === 'size') row.push(String(m.bodyChars));
      parts.push(row.join(SEP));
    }
    return parts.join(SEP);
  }

  /**
   * 日付だけの指紋。⚠ **丸めた後**を使う ── 生の `updatedAt` だと、同じ日の保存
   * (秒だけ違う)でも変わってしまい、**字が 1 文字も変わらないのに塗り直す**。
   */
  private dateSignature(state: AppState): string {
    const dayStamp = listDayStamp(new Date());
    /**
     * 🔑 **同じ `entryMetas` と同じ年なら、前の答えを返す**(#1087 性能調査 §5)。
     * ⚠ 選ぶだけの描画でも毎回全件(3,000 件で約 12 ms)を回していた。`entryMetas` は
     *   reducer が**必ず新しい Map** で差し替える(その場で書き換えない)ので、参照が同じなら
     *   中身も同じ。年は日付の字を変えうる(年をまたぐと `MM/DD` ⇔ `YYYY/MM/DD`)ので鍵に入れる。
     */
    if (this.dateMemo !== null && this.dateMemo.metas === state.entryMetas && this.dateMemo.dayStamp === dayStamp)
      return this.dateMemo.sig;
    /**
     * 🔑 **違うのが時刻だけで、画面の字(丸めた日付)も変わらないなら、前の答えを返す**(#1087)。
     * ⚠ 保存の ack は新しい Map を作るので、上の参照比較は外れる ── 5,000 件の字を作り直すのは
     *   「1 件の更新日時が同日に動いた」だけの回(いちばん多い回)である。丸めた字が 1 件でも
     *   変わる回(日をまたいだ / 初めて日付が付いた)は、ここを通らず従来どおり全件で作る。
     */
    if (this.dateMemo !== null && this.dateMemo.dayStamp === dayStamp) {
      const pairs = stampChanges(this.dateMemo.metas, state.entryMetas);
      if (pairs !== null && pairs.every(([a, b]) => this.listDate(a.updatedAt, dayStamp) === this.listDate(b.updatedAt, dayStamp))) {
        this.dateMemo = { metas: state.entryMetas, dayStamp, sig: this.dateMemo.sig };
        return this.dateMemo.sig;
      }
    }
    const parts: string[] = [];
    for (const m of state.entryMetas.values()) {
      parts.push(m.lid, this.listDate(m.updatedAt, dayStamp));
    }
    const sig = parts.join(String.fromCharCode(0));
    this.dateMemo = { metas: state.entryMetas, dayStamp, sig };
    return sig;
  }

  /**
   * 日付のセルだけを差し替える(**行の node は作り直さない**)。
   * ⚠ 並べ替えが「更新」順のときは日付が**並びを変えうる**ので、呼び手が
   *   その場合を除いている(`render` の門)。
   */
  private patchDates(state: AppState): void {
    const dayStamp = listDayStamp(new Date());
    for (const [lid, tr] of this.rows) {
      const m = state.entryMetas.get(lid);
      const cell = tr.querySelector<HTMLElement>('[data-pkc-field="updated"]');
      if (!m || !cell) continue;
      cell.textContent = this.listDate(m.updatedAt, dayStamp);
      const full = formatStoredDate(m.updatedAt, '');
      if (full) cell.title = `更新 ${full}`;
      else setTipTitle(cell, null);
    }
    this.lastDates = this.dateSignature(state);
  }

  /**
   * 🔴 **押したのに入らなかったタグを、欄へ戻す**(#640 案 A。user 裁定 2026-09-04)。
   *
   * > user の物語: `#請求 #未払 #今月` と打って押した。3 つ目だけ「条件は 8 つまで」で
   * > 断られた。⚠ 直す前は欄が**空**で、理由の帯に名前が出るだけ ── 直すには打ち直し。
   *
   * 🔑 断りは効果層から**後で**来るので、欄の字は state(`refusedTags`)から描く。
   *   全部通れば空のまま(これまでどおり)。
   * ⚠ **奪い返さない**:欄の字が「こちらが最後に書いた字」でも空でもなければ、user が
   *   打ち始めている(断りは ms 単位で遅れて来る)── 触らない。
   * ⚠ 下の `render` の早期 return より**前**に呼ぶ ── `refusedTags` は面の指紋に
   *   入っていない(入れると帯ごと組み直す)ので、門の後ろでは 1 度も走らない。
   */
  private paintRefusedTags(state: AppState): void {
    const host = this.moveBar;
    if (host === null) return;
    for (const field of TAG_INPUT_FIELDS) {
      // 🔑 打った字と同じ形(`#` 区切り)で戻す ── そのまま押し直せる(`splitTags` が読む)
      const text = state.refusedTags[field].map((t) => `#${t}`).join(' ');
      const was = this.paintedRefused[field];
      if (text === was) continue;
      const el = host.querySelector<HTMLInputElement>(`input[data-pkc-field="${field}"]`);
      // ⚠ 欄が無い回は控えを進めない ── 帯が出た次の描画で戻す
      if (el === null) continue;
      this.paintedRefused[field] = text;
      if (el.value !== '' && el.value !== was) continue;
      el.value = text;
      /**
       * 🔴 断られたタグを戻した欄は**見える所に出す**(#1982 ③-c)── 欄はタグを開いたときだけ見えるので、
       *   開いていないと戻した字が隠れたまま残り、次に開いたとき突然現れる。
       */
      const bulk = el.closest<HTMLElement>('[data-pkc-field="filer-bulk"]');
      if (text !== '' && bulk !== null) {
        bulk.setAttribute(BULK_TAG_MODE_ATTR, '');
        this.bulkTagMode = true;
        bulk.querySelector('[data-pkc-field="bulk-tag-toggle"]')?.setAttribute('aria-expanded', 'true');
      }
    }
  }

  /**
   * 行が出している材料の指紋(#1087)。⚠ `buildRow` が読む物と**同じ**でなければならない ──
   * 足りないと古い字の行が残り、多いと持ち越せない。
   * ⚠ 更新日の `title`(`formatStoredDate`)は入れない ── 日付(年月日)だけの関数で、
   *   `formatListDate` と同じ `updatedAt` から決まる(年は両方 `dayStamp` が決める)。入れても
   *   外しても結果が同じ(変異試験で等価と確かめた)。時刻は両方とも出さない。選択と印は**含めない**(`reconcileRows` が
   * 属性だけを合わせる ── 行の node を作り直さずに済ませる)。
   */
  private rowSignature(
    m: EntryMeta,
    renaming: boolean,
    parentName: string | undefined,
    dayStamp: number,
    label: number | undefined,
    syncReason: string | undefined = undefined,
  ): string {
    return [
      m.title,
      // 🔴 選択同期の印(#2066 段 5-B)── `buildRow` が読む物と同じ(効いていないときは空)
      syncReason ?? '',
      // 🔴 色ラベル(#1982 段 4)── 行の左の線に出す材料なので指紋に入れる(`buildRow` が読む物と同じ)
      label === undefined ? '' : String(label),
      m.archetype,
      this.listDate(m.updatedAt, dayStamp),
      renaming ? 'r' : '',
      parentName ?? '',
    ].join('\u0000');
  }

  /** 1 行を組む。⚠ 材料を増やしたら `rowSignature` も同じだけ増やす。 */
  private buildRow(
    m: EntryMeta,
    state: AppState,
    marked: ReadonlySet<string>,
    parentName: string | undefined,
  ): HTMLTableRowElement {
    const tr = document.createElement('tr');
    tr.setAttribute('data-pkc-entry', m.lid);
    tr.setAttribute('data-pkc-action', 'select-entry');
    tr.setAttribute('data-pkc-archetype', m.archetype);
    /**
     * 🔴 **掴んで動かす**(#240 段④。user 指示 2026-08-17「D&D を導入すること」)。
     * ⚠ 落とし先は**フォルダの行**と**パンくず**の 2 つ ── 行の**上半分 / 下半分**に
     * 落とすと並べ替えになる(#215。判定は `binder.ts` の `reorderTargetOf`)。
     * ⚠ `draggable` は行そのものに置く(セルに置くと掴む場所が読めない)。
     */
    tr.setAttribute('draggable', 'true');
    /**
     * 🔴 **行に焦点を持たせる**(user 裁定 2026-08-18「OS のファイラに似せる」)。
     * ⚠ 焦点が無いと `Enter` / `Delete` を**どこで効かせるか**が決まらない ──
     *   面をまたいで効かせると、#240 の着地前レビューで踏んだ「見えない所で
     *   印が増える」を繰り返す。押した行が焦点を持つのが OS と同じ形である。
     * ⚠ `-1` にする(Tab の巡回には入れない)── 行が何百件も在るので、
     *   Tab で 1 行ずつ辿らせるのは動線として悪い。
     */
    tr.tabIndex = -1;
    if (m.archetype === 'folder') tr.setAttribute('data-pkc-drop', 'folder');
    /**
     * 🔴 **スマートフォルダにも落とせる**(#421 段①。user 裁定 2026-08-26)。
     * ⚠ 印は `folder` と**別の値**にする ── 落ちた結果が違う(移すのではなく、
     *   **条件のタグが本文に付く**)ので、同じ印にすると受け手が見分けられない。
     */
    else if (m.archetype === SMART_ARCHETYPE) tr.setAttribute('data-pkc-drop', 'smart');
    // 🔴 色ラベル(#1982 段 4)── 行の左端の線(CSS が `--note-N` で引く)。選択の線とは別の辺(右の端)で出す
    const noteLabel = state.noteLabels.get(m.lid);
    if (noteLabel !== undefined) tr.setAttribute('data-pkc-note-label', String(noteLabel));
    // 🔴 選択同期(#2066 段 5-B)── 同期が入 かつ 選んだエントリだけ同期のときだけ。対象外の行には何も付けない
    const syncReason = syncReasonOf(state, m.lid);
    if (syncReason !== undefined) tr.setAttribute('data-pkc-sync-scope', syncReason);
    if (m.lid === state.selectedLid) tr.setAttribute('data-pkc-selected', '');
    // ⚠ **開いている**(`selected`)と**印を付けた**(`marked`)は別の印である
    paintRowMark(tr, marked.has(m.lid));
    const name = document.createElement('td');
    name.setAttribute('data-pkc-field', 'title');
    // ⚠ 図案は**題名の文字列に混ぜない**(P9 段③)。以前は '📁 ' を題名の頭に
    //    連結していたので、題名の文字列そのものが figure を含んでいた
    //    (絞り込み・突合・読み上げが全部それを題名として扱う)
    // 🔑 **全部の種別に図案を出す**(一覧と同じ規則)── フォルダだけ出していた頃は
    //    他の種別が無印で、種別の列も畳まれていたので**何のノートか分からなかった**
    const chip = iconSpan(ARCHETYPE_ICONS[m.archetype] ?? 'dot');
    chip.setAttribute('data-pkc-chip', m.archetype);
    chip.title = archetypeLabel(m.archetype);
    if (m.lid === state.renamingLid) {
      /**
       * 🔴 **その場で名前を打ち替える**(#215 ── 2 ペインの `dual-rename` を左の列へ写した)。
       * ⚠ 綴り(`row-rename`)は一覧タブの行と**同じ** ── binder の鍵(Enter / Esc)と
       *   focusout の受け手が 1 本で両方を拾う(面ごとに受け手を作らない。§7)。
       * ⚠ 焦点と全選択は表を組み終えた後に当てる(`render` の末尾)。
       */
      const input = document.createElement('input');
      input.type = 'text';
      input.value = m.title;
      input.setAttribute('data-pkc-field', 'row-rename');
      input.setAttribute('data-pkc-entry', m.lid);
      input.setAttribute('aria-label', '新しい名前');
      name.append(chip, input);
    } else {
      name.append(chip, document.createTextNode(m.title));
      if (syncReason !== undefined) name.append(syncScopeMark(syncReason));
      // 🔴 長い題名は列で切れる ── 全文を hover で読める(#1087 L5)。「中まで全部出す」の行は下で親の名前を足す
      name.title = m.title;
            if (parentName !== undefined) {
        /**
         * 🔴 **題名の右に、小さく薄く**(#813)。⚠ 色は**情報にだけ**(`--muted` 1 色・新色なし)。
         * ⚠ 長いときは**親の名前の側**を `…` で切る(題名を切らない ── CSS)。
         * ⚠ `row-rename` の入力欄の行には添えない(打ち替え中は欄だけ)。
         */
        const hint = document.createElement('span');
        hint.setAttribute('data-pkc-field', 'parent-name');
        hint.textContent = `─ ${parentName}`;
        name.append(hint);
        name.title = `${m.title}(${parentName} の中)`;
      }
    }
    // 🔴 色ラベルは色だけの手がかりにしない(#1982 段 4)── 題名の hover / 読み上げに「色ラベル: 緑」を添える
    if (noteLabel !== undefined && m.lid !== state.renamingLid) {
      const hint = noteLabelHint(noteLabel);
      if (hint !== '') name.title = `${name.title || m.title}(${hint})`;
    }
    const updated = document.createElement('td');
    // ⚠ 目印を付ける ── 日付だけの変化はここを差し替えて済ませる(#270)
    updated.setAttribute('data-pkc-field', 'updated');
    // ⚠ 生の SQLite UTC 文字列(`2026-08-03 13:11:39`)を出さない。
    // 🔑 **一覧の行と同じ形**(今年は MM/DD)にする(P9 段③)── `YYYY/MM/DD` だと
    //    狭い列に収まらず `2026/08/` で切れていた(実測)。年まで見たいときは
    //    hover の `title` に出す(一覧の行と同じ作法)
    updated.textContent = this.listDate(m.updatedAt, listDayStamp(new Date()));
    const full = formatStoredDate(m.updatedAt, '');
    if (full) updated.title = `更新 ${full}`;
    tr.append(name, updated);
    return tr;
  }

  /**
   * 🔴 **行を持ち越して並べ直す**(#1087)。
   *
   * - 指紋が同じ行は **node をそのまま使う**(作り直さない ── 5,700 件の追加で 2.7 秒・
   *   +185〜190 MB だった実体)。選択と印は属性だけ合わせる。
   * - 消えた行・指紋が変わった行は外し、新しい行は**入るべき位置へ差し込む**
   *   (並びが同じなら 1 回も動かさない)。
   * ⚠ 行の node を作り直さない → 掴んでいる手の下の行が消えない(#270 と同じ向き)。
   */
  private reconcileRows(
    tbody: HTMLTableSectionElement,
    list: readonly EntryMeta[],
    state: AppState,
    parentNames: ReadonlyMap<string, string>,
  ): void {
    this.list = list;
    this.parentNames = parentNames;
    this.pos.clear();
    for (let i = 0; i < list.length; i += 1) this.pos.set(list[i]!.lid, i);
    this.grid = list.length > GRID_ROW_THRESHOLD;
    this.chunkSize = this.grid ? ROW_CHUNK : Math.max(1, list.length);
    if (this.chunks.length === 0) this.chunks.push(tbody);
    this.applyChunks(this.wantedChunks(state, false), state);
    if (this.grid) {
      this.watchScroll();
      // 配置が済んだ後の位置で、組む塊をもう一度合わせる(位置を戻す・面の大きさが変わる等。変わらなければ何もしない)
      this.onScroll();
    }
  }

  /**
   * 🔴 **いま組む塊**(#1087 台帳④)。格子でなければ全部(1 塊)。格子なら、画面に見えている範囲の前後
   * (`WINDOW_PAD_PX`)+ **焦点のある行** + **名前を打ち替えている行**の塊 ── 焦点を持つ node を外すと
   * 鍵が全部死ぬ(`render` の「焦点を落とさずに組み直す」の注記)ので、焦点の塊は外さない。
   * ⚠ 位置が読めない(高さ 0・まだ配置されていない)ときは先頭から `FALLBACK_CHUNKS` 塊。
   */
  private wantedChunks(state: AppState, live: boolean): Set<number> {
    const need = Math.max(1, Math.ceil(this.list.length / this.chunkSize));
    const want = new Set<number>();
    if (!this.grid) {
      want.add(0);
      return want;
    }
    // 🔴 全部の塊を組む場合: 印刷の間(紙には全行が出る)/ `hidden="until-found"` に対応しないブラウザ
    //    (組まない塊をブラウザ内検索が見つけられないので、行を全部残す ── 50 行の塊 + `content-visibility` の作り)
    if (this.printAll || !('onbeforematch' in this.region.ownerDocument.documentElement)) {
      for (let c = 0; c < need; c += 1) want.add(c);
      return want;
    }
    const [lo, hi] = this.windowRange(need, live);
    for (let c = lo; c <= hi; c += 1) want.add(c);
    // 画面の外へ出た塊のうち、すぐ外(1 塊)は残す ── 行き来で組み直しを繰り返さない
    for (const c of this.mounted) if (c >= lo - 1 && c <= hi + 1 && c < need) want.add(c);
    const pin = (lid: string | null | undefined): void => {
      if (lid === null || lid === undefined || lid === '') return;
      const at = this.pos.get(lid);
      if (at !== undefined) want.add(Math.floor(at / this.chunkSize));
    };
    pin(state.renamingLid);
    pin(this.dragLid);
    const active = this.region.ownerDocument.activeElement;
    if (active instanceof HTMLElement && this.region.contains(active)) {
      pin(active.closest('[data-pkc-entry]')?.getAttribute('data-pkc-entry'));
    }
    return want;
  }

  /** 見えている範囲に掛かる塊の添字(両端を含む)。読めなければ先頭の数塊。 */
  private windowRange(need: number, live: boolean): [number, number] {
    const fallback: [number, number] = [0, Math.min(need, FALLBACK_CHUNKS) - 1];
    /**
     * 🔴 **描き直しの途中では位置を読まない**(読むと、直前に書き換えた分の配置をその場で払う ── `scroll-memory.ts` の注記と同じ)。
     * 前に読んだ範囲(`hint`)を使い、配置が済んだ後の `syncWindow`(`live`)が読み直して合わせる。
     */
    if (!live) {
      const h = this.hint;
      if (h === null) return fallback;
      const hi = Math.min(need - 1, h[1]);
      return hi < h[0] ? fallback : [h[0], hi];
    }
    const scroller = this.scroller;
    const first = this.chunks[0];
    if (scroller === null || first === undefined || !first.isConnected) return fallback;
    const view = scroller.clientHeight;
    if (!(view > 0)) return fallback;
    // 表の先頭の塊から見て、スクロールの上端がどれだけ下か(負 = 表の上に余白がある)
    const off = scroller.getBoundingClientRect().top - first.getBoundingClientRect().top;
    const h = this.chunkSize * GRID_ROW_PX;
    const lo = Math.max(0, Math.floor((off - WINDOW_PAD_PX) / h));
    const hi = Math.min(need - 1, Math.floor((off + view + WINDOW_PAD_PX) / h));
    if (hi < lo) return fallback;
    this.hint = [lo, hi];
    return [lo, hi];
  }

  /** スクロールの受け手を付ける(器が替わったときだけ付け替える)。 */
  private watchScroll(): void {
    const scroller = this.region.closest<HTMLElement>('[data-pkc-region="browse-host"]');
    if (scroller === this.scroller) return;
    this.scroller?.removeEventListener('scroll', this.onScroll);
    this.scroller = scroller;
    scroller?.addEventListener('scroll', this.onScroll, { passive: true });
  }

  /** スクロール(または位置の変化)のあとに、組む塊を合わせる。変わらなければ何もしない。 */
  private syncWindow(): void {
    const state = this.curState;
    if (!this.grid || state === null || this.table === null || !this.table.isConnected) return;
    const want = this.wantedChunks(state, true);
    if (want.size === this.mounted.size && [...want].every((c) => this.mounted.has(c))) return;
    this.applyChunks(want, state);
  }

  /**
   * 🔴 **組まれていない行を組んで、その要素を返す**(`FILER_MOUNT_EVENT` の受け手)。
   * 表に無い lid なら `null`。⚠ 組んだ塊は次のスクロールで外れうる ── 呼び手は**すぐ**使う(焦点・位置)。
   */
  private mountRow(lid: string): HTMLElement | null {
    const have = this.rows.get(lid);
    if (have !== undefined) return have;
    const at = this.pos.get(lid);
    const state = this.curState;
    if (at === undefined || state === null) return null;
    const want = new Set(this.mounted);
    want.add(Math.floor(at / this.chunkSize));
    this.applyChunks(want, state);
    return this.rows.get(lid) ?? null;
  }

  /**
   * 🔴 **組まない塊に、題名だけの軽い行を 1 つ置く**(ブラウザ内検索 Ctrl+F が画面の外のノートを見つけるため)。
   * `hidden="until-found"` の行は描かれないが、検索は当たる。当たると `beforematch` が飛び、その塊を組む(`onBeforeMatch`)。
   * ⚠ 行の数だけ作らない ── 1 塊に 1 行・1 つの文字列(3,000 件でも 60 個)。中身が同じなら作り直さない。
   */
  private paintFindText(chunk: HTMLTableSectionElement, from: number, count: number): void {
    const titles: string[] = [];
    for (let i = from; i < from + count; i += 1) titles.push(this.list[i]!.title);
    const text = titles.join('\n');
    let tr = chunk.querySelector<HTMLTableRowElement>(':scope > tr[data-pkc-chunk-find]');
    if (tr === null) {
      tr = document.createElement('tr');
      tr.setAttribute('data-pkc-chunk-find', '');
      tr.setAttribute('hidden', 'until-found');
      tr.setAttribute('aria-hidden', 'true');
      tr.append(document.createElement('td'));
    }
    // ブラウザは一致を見せるとき `hidden` を外す ── 組まない塊に戻すときに付け直す
    if (tr.getAttribute('hidden') !== 'until-found') tr.setAttribute('hidden', 'until-found');
    const td = tr.firstElementChild!;
    if (td.textContent !== text) td.textContent = text;
    if (tr.parentNode !== chunk) chunk.append(tr);
  }

  /**
   * `want` の塊だけ行を組み、ほかは空の塊(行と同じ高さ)にする。
   * 🔑 行の node は持ち越す(指紋が同じなら作り直さない)。⚠ 組まない行は**指紋も作らない**
   * (3,000 件の指紋を毎回作っていた費用が、組む行の数に縮む)。
   */
  private applyChunks(want: ReadonlySet<number>, state: AppState): void {
    const list = this.list;
    const size = this.chunkSize;
    const need = Math.max(1, Math.ceil(list.length / size));
    const dayStamp = listDayStamp(new Date());
    const marked = new Set(state.selection);
    const nextRows = new Map<string, HTMLTableRowElement>();
    const nextSigs = new Map<string, string>();
    const parts = new Map<number, HTMLTableRowElement[]>();
    for (let c = 0; c < need; c += 1) {
      if (!want.has(c)) continue;
      const part: HTMLTableRowElement[] = [];
      const to = Math.min(list.length, (c + 1) * size);
      for (let i = c * size; i < to; i += 1) {
        const m = list[i]!;
        const parentName = this.parentNames.get(m.lid);
        const sig = this.rowSignature(m, m.lid === state.renamingLid, parentName, dayStamp, state.noteLabels.get(m.lid), syncReasonOf(state, m.lid));
        let tr = this.rows.get(m.lid);
        if (tr !== undefined && this.rowSigs.get(m.lid) === sig) {
          const sel = m.lid === state.selectedLid;
          if (tr.hasAttribute('data-pkc-selected') !== sel) {
            if (sel) tr.setAttribute('data-pkc-selected', '');
            else tr.removeAttribute('data-pkc-selected');
          }
          const mk = marked.has(m.lid);
          if (tr.hasAttribute('data-pkc-marked') !== mk) paintRowMark(tr, mk);
        } else {
          tr = this.buildRow(m, state, marked, parentName);
        }
        nextRows.set(m.lid, tr);
        nextSigs.set(m.lid, sig);
        part.push(tr);
      }
      parts.set(c, part);
    }
    const keep = new Set<Node>(nextRows.values());
    for (const tr of this.rows.values()) if (!keep.has(tr)) tr.remove();
    const renamingRow = state.renamingLid === null ? undefined : nextRows.get(state.renamingLid);
    while (this.chunks.length < need) {
      const next = document.createElement('tbody');
      this.chunks[this.chunks.length - 1]!.after(next);
      this.chunks.push(next);
    }
    for (let c = 0; c < need; c += 1) {
      const chunk = this.chunks[c]!;
      const count = Math.min(list.length, (c + 1) * size) - c * size;
      const part = parts.get(c);
      if (part !== undefined) {
        // 検索の一致の移し替え(`settleMatch`)が済むまでは、軽い行を残す
        if (!this.keepFind.has(c)) chunk.querySelector(':scope > tr[data-pkc-chunk-find]')?.remove();
        this.placeRows(chunk, part, renamingRow);
        chunk.removeAttribute('data-pkc-chunk-empty');
        chunk.style.removeProperty('height');
        // 🔑 まだ描いていない塊の仮の高さ(描いた後はブラウザが実寸を憶える ── `auto`)
        if (this.grid) chunk.style.setProperty('contain-intrinsic-size', `auto ${count * GRID_ROW_PX}px`);
        else chunk.style.removeProperty('contain-intrinsic-size');
      } else {
        /**
         * 🔴 **組まない塊は、組んだときと同じ高さの空の塊**(スクロールの長さを変えない)。
         * 高さ = 行数 × 26px + 表の最初の行の上の 0.5px(最初の塊)+ 最後の塊の下の 0.5px
         * (CSS の `tbody:last-of-type` の padding。`box-sizing: border-box` なので高さに含める)。
         */
        chunk.setAttribute('data-pkc-chunk-empty', '');
        const h = count * GRID_ROW_PX + (c === 0 ? 0.5 : 0) + (c === need - 1 ? 0.5 : 0);
        chunk.style.setProperty('height', `${h}px`);
        chunk.style.removeProperty('contain-intrinsic-size');
        this.paintFindText(chunk, c * size, count);
      }
    }
    // ⚠ 余った塊は空(残す行は全部どこかの塊へ入れ終えた / 消えた行は上で外した)
    while (this.chunks.length > need) this.chunks.pop()!.remove();
    this.rows.clear();
    for (const [lid, tr] of nextRows) this.rows.set(lid, tr);
    this.rowSigs.clear();
    for (const [lid, sig] of nextSigs) this.rowSigs.set(lid, sig);
    this.mounted = new Set(want);
  }

  /**
   * 1 つの塊の中を `part` の順に並べる(並びが同じなら 1 回も動かさない)。
   * ⚠ 別の塊に在る行も `insertBefore` でここへ移る(塊をまたいだ並べ替え)。
   */
  private placeRows(
    tbody: HTMLTableSectionElement,
    part: readonly HTMLTableRowElement[],
    renamingRow: HTMLTableRowElement | undefined,
  ): void {
    let cursor: ChildNode | null = tbody.firstChild;
    for (const tr of part) {
      /**
       * 🔴 **名前を打ち替えている行の node は動かさない**(#1087 のレビュー)。焦点のある node を
       * `insertBefore` で動かすと焦点が外れ、`focusout` が**打ちかけの名前を確定**してしまう
       * (chromium・headless_shell とも実測)。その行の手前に居る行を末尾へ退けて、行は動かさず、
       * 退けた行は後の周回で正しい位置へ入る。
       */
      if (tr === renamingRow && tr.parentNode === tbody) {
        while (cursor !== null && cursor !== tr) {
          const next: ChildNode | null = cursor.nextSibling;
          tbody.append(cursor);
          cursor = next;
        }
      }
      if (tr === cursor) cursor = cursor.nextSibling;
      else tbody.insertBefore(tr, cursor);
    }
  }

  /**
   * @returns 一覧(表・周りの帯)を**組み直した**か。`false` = 属性の書き換えだけ(選択・印・日付の字)か何もしなかった回。
   *   呼び手(`browse.ts`)は、配置が動いていない回にスクロール位置を書き戻さない(書き戻しは配置を強いる ── 1 キーあたり 1 回の配置計算)。
   */
  render(state: AppState): boolean {
    this.curState = state;
    this.metaCount = state.entryMetas.size;
    this.paintRefusedTags(state);
    /**
     * 🔴 **参照が変わっただけで作り直さない**(2026-08-06)。
     *
     * `entryMetas` は保存 ack の `ENTRY_STAMPED` が**必ず新しい Map** で差し替える。
     * 参照比較だけを指紋にすると、**画面に出る文字が 1 字も変わらないのに**この面を
     * 丸ごと `textContent = ''` して組み直す ── そのとき「ゴミ箱」「移動」「上へ / 下へ」の
     * `<button>` が別の node になり、押そうとしていた target が消える。
     * binder は `root.contains(el)` を通らない target を黙って捨てるので、
     * **無言の dead click** になる(情報ペインで実際に踏んだ形。同 file の
     * `inspector.ts` の冒頭に経緯)。
     * ⚠ この面が出す更新日は `MM/DD`(同日の保存では**同じ文字列**)なので、
     *   「参照が変わった」の大半は**見た目の変化ゼロ**である。
     * 🔑 だから指紋は**画面に出る材料そのもの**にする ── 参照ではなく内容。
     */
    /**
     * 🔴 **並び順と本文検索の当たりも指紋に入れる**(着地前レビュー 3)。
     * ⚠ `filerRows` へ渡しているのに指紋に入れていなかったので、`SET_ENTRY_SORT`
     *    では**1 バイトも描き直さなかった** ── 並べ替えの `<select>` は
     *    `findBar` に在って**フォルダタブでも見えている**ので、段⑤ で既定に
     *    なったこの面に、押しても何も起きない操作子が出ていた。
     * ⚠ 同じ罠は sidebar で既に踏んで直してある(`sidebar.ts` の `lastSort` /
     *    `lastHits`)── **回帰 test がそちらしか import していなかった**ので、
     *    こちらは誰にも守られていなかった(CLAUDE.md「test の import 一覧」)。
     */
    /**
     * 🔴 **日付だけの変化**(#270)。⚠ 「更新」で並べているときは**並びを変えうる**
     * ので、`listChanged` に数えて建て直す ── 字だけ差し替えると**並びが嘘になる**。
     * ⚠ ここで数えないと、この先の「選択だけの変化」の速い経路が**飲み込む**
     *   (日付を指紋から外した瞬間に露見した ── 回帰 test が捕まえた)。
     */
    const datesChanged = this.dateSignature(state) !== this.lastDates;
    const sortedByDate = state.entrySort === 'updated';
    // 🔑 指紋は 1 回だけ作る(下の控えでも使う。#1087)
    const metasSig = state.entryMetas !== this.lastMetas ? this.metaSignatureNow(state) : null;
    const listChanged =
      (datesChanged && sortedByDate) ||
      state.relations !== this.lastRelations ||
      state.filterQuery !== this.lastFilter ||
      // 🔴 **種類の絞りも指紋**(#411)── 入れないと**札を押しても描き直さない**
      //    (`filerRows` へ渡しているのに指紋に入れ忘れた、の再演。実ブラウザが拾った)
      state.kindFilter !== this.lastKinds ||
      state.labelFilter !== this.lastLabelFilter ||
      state.noteLabels !== this.lastLabels ||
      // 🔴 選択同期の写し(#2066 段 5-B)── 印を付け外しする(同じ中身なら reducer が参照を替えない)
      state.syncScope !== this.lastSyncScope ||
      state.entrySort !== this.lastSort ||
      state.entrySortDesc !== this.lastSortDesc ||
      // 🔴 並べ直しの時機は reducer が決める(`settleOpenedOrder`)── 開いただけでは変わらない
      (state.entrySort === 'opened' && state.openedAtShown !== this.lastOpenedShown) ||
      state.filerFlatten !== this.lastFlatten ||
      state.searchHits !== this.lastHits ||
      /**
       * 🔴 **当たりが届いたら組み直す**(#421 段①)。⚠ 入れないと、集め終わって
       *   結果が来ても**「集めています…」のまま凍る**(state は変わっているのに
       *   この門が全部 false になる)。
       */
      state.smartHits !== this.lastSmartHits ||
      /**
       * 🔴 **名前の打ち替えも指紋**(#215)── 入力欄は行の中に描くので、始まりも終わりも
       *   表ごと組み直す(2 ペインと同じ形)。⚠ 入れないと「名前を変える」を押しても
       *   欄が出ない(state だけ動いて画面が嘘をつく ── `marksChanged` と同じ罠)。
       */
      state.renamingLid !== this.lastRenaming ||
      (metasSig !== null && metasSig !== this.lastSignature);
    /**
     * 🔑 **一覧が変わらなかったら、参照の控えだけ進める**(#1087)。
     * ⚠ 保存の ack は `entryMetas` を新しい Map にするが、題名も並びも同じなら指紋は同じ ──
     *   控えを進めないと、以後**選ぶだけの描画でも毎回** `metaSignature` を全件回す。
     *   `listChanged` が false なら「参照が同じ」か「指紋が同じ」なので、進めても一覧は変わらない。
     */
    if (!listChanged) this.lastMetas = state.entryMetas;
    const selectionChanged = state.selectedLid !== this.lastSelected;
    // ⚠ 現在地は選択と**別に**変わる(#240 段①)── 指紋に入れないと、
    //    フォルダへ入っても表が組み直されない
    const scopeChanged = state.scopeLid !== this.lastScopeLid;
    // ⚠ 印(複数選択)も指紋に入れる(#240 段②)── 入れないと Ctrl クリックしても
    //    行の印が付かない(state だけ動いて画面が嘘をつく)
    const marksChanged = state.selection.join(' ') !== this.lastMarks;
    const trashChanged = state.trashPanel !== this.lastTrash;

    /**
     * 🔴 **日付だけが変わったら、セルの字を差し替えて帰る**(#270)。
     *
     * ⚠ 建て直すと、**掴もうとしている手の下で行が消える / 動く**。実ブラウザで
     *   30 回測って、押下ごと奪われる回と、狙った行が動いて別の所へ落ちる回の
     *   両方を記録した(`metaSignature` の注記)。
     * ⚠ **「更新」で並べているときは除く** ── そのときは日付が**並びを変えうる**ので、
     *   字だけ差し替えると**並びが嘘になる**(建て直すほうが正しい)。
     */
    if (
      datesChanged &&
      !sortedByDate &&
      !listChanged &&
      !selectionChanged &&
      !trashChanged &&
      !scopeChanged &&
      !marksChanged &&
      this.rows.size > 0
    ) {
      this.patchDates(state);
      // ⚠ 参照の控えも進める ── 進めないと次の描画で「一覧が変わった」と読まれる
      this.lastMetas = state.entryMetas;
      return false;
    }

    if (
      !listChanged &&
      !selectionChanged &&
      !trashChanged &&
      !scopeChanged &&
      !marksChanged &&
      !datesChanged
    )
      return false;

    /**
     * 🔴 **現在地は state が持つ**(#240 段①)。直す前はここが
     * `resolveFilerScope(state.selectedLid, …)` ── **選ぶと入ってしまう**ので、
     * user 指示「ダブルクリックで開く」も、この先の複数選択も成り立たなかった。
     * ⚠ 消えた lid は `removeEntry` が畳むので、ここでは引けなければルート扱い。
     */
    const scopeLid = state.scopeLid;
    const scope = scopeLid === null ? null : (state.entryMetas.get(scopeLid) ?? null);

    if (!listChanged && !trashChanged && scopeLid === this.lastScopeLid) {
      // 選択だけの変化(scope 不変)── 属性 patch のみで済ませる
      if (this.lastSelected) {
        this.rows.get(this.lastSelected)?.removeAttribute('data-pkc-selected');
      }
      if (state.selectedLid) {
        this.rows.get(state.selectedLid)?.setAttribute('data-pkc-selected', '');
      }
      this.lastSelected = state.selectedLid;
      this.paintMarks(state);
      // 🔴 **居場所の帯は選択に追従する**(2026-08-05)。ここを忘れると、
      //    行を選び直しても帯は**前に選んでいたものを指したまま**になり、
      //    「移動」を押すと**別のノートが動く**(見えない取り違え)
      this.renderMoveBar(state, scope);
      return false;
    }

    /**
     * 🔑 **ノートの一覧が前と同じなら、指紋は作り直さない**(#1087)。⚠ 検索で打つたびに、
     *   一覧(`entryMetas`)は同じなのに全件の指紋を作り直していた(3,000 件で 1 字ごとの JS の上位)。
     *   `lastMetas` と同じ参照のとき `lastSignature` はその一覧から作った値である
     *   (控えを進める 2 か所は、どちらも「指紋が同じ」と確かめた後に進めている)。
     */
    if (state.entryMetas !== this.lastMetas) this.lastSignature = metasSig ?? this.metaSignatureNow(state);
    this.lastMetas = state.entryMetas;
    this.lastRelations = state.relations;
    this.lastSelected = state.selectedLid;
    this.lastScopeLid = scopeLid;
    this.lastTrash = state.trashPanel;
    this.lastFilter = state.filterQuery;
    this.lastKinds = state.kindFilter;
    this.lastLabelFilter = state.labelFilter;
    this.lastLabels = state.noteLabels;
    this.lastSyncScope = state.syncScope;
    this.lastSort = state.entrySort;
    this.lastSortDesc = state.entrySortDesc;
    this.lastOpenedShown = state.openedAtShown;
    this.lastFlatten = state.filerFlatten;
    this.lastHits = state.searchHits;
    this.lastSmartHits = state.smartHits;
    this.lastMarks = state.selection.join(' ');
    this.lastDates = this.dateSignature(state);
    this.lastRenaming = state.renamingLid;

    /**
     * 🔴 **行を決めるのは `filerRows` 1 か所**(#240 段②)。
     *
     * ⚠ ここで組み直すと、**範囲選択(reducer)と表示(ここ)が別の並びを持つ** ──
     * 目で見た範囲と選ばれる範囲が食い違う、いちばん気づけない形になる
     * (CLAUDE.md §7)。⚠ 絞り込みは全部の面に同じ規則で効かせる(review M-3)。
     * 🔑 **並び順(#183)もここで効く**ようになった ── 直す前、フォルダ面は
     * 並べ替えを 1 度も見ておらず、一覧タブで題名順にしても中は作成順のままだった。
     */
    const q = normalizeQuery(state.filterQuery);
    const list = filerRows(scopeLid, state.entryMetas, state.relations, filerRowOptions(state));
    /**
     * 🔴 **「中まで全部出す」の間、孫以深の行に親フォルダの名前を添える**(#813)。
     * ⚠ どの行に付くかは純関数 `flatParentNames` 1 か所(切 / 直下の行 / スマートフォルダは空)。
     */
    const parentNames = flatParentNames(
      scopeLid,
      list,
      state.entryMetas,
      state.relations,
      // 🔴 語を打っている間も平らである(`filerFlattenNow`)── 行を決める側と同じ答えを見る
      filerFlattenNow(state),
    );

    /**
     * 🔴 **焦点を落とさずに組み直す**(2026-08-18。実ブラウザで実測)。
     *
     * この面は `textContent = ''` で**丸ごと**作り直すので、中に焦点があると
     * `document.activeElement` は **`body` へ落ちる**。⚠ すると
     * `binder` の「フォルダの表の中でだけ効く」門(`closest(...)`)に当たらなくなり、
     * **鍵が 1 手で全部死ぬ**(Enter で入ったあとの Backspace / Delete / Ctrl+A)。
     * ⚠ binder 側で「dispatch のあとに置き直す」形では足りない ── **その後に来る
     * 別の再描画**(本文の読み込み完了など)でまた落ちる。実際、中身のある
     * フォルダへ入る smoke がそれで落ちた(焦点は `body` に在った)。
     * 🔑 **壊す側が直す** ── 組み直す直前に「中に焦点があったか」を採り、
     *   組み直したあとに**同じ行**(無ければ先頭行、無ければ表)へ戻す。
     * ⚠ 外に焦点があるときは**触らない**(絞り込み欄に打っている最中に
     *   奪うと、打鍵が表へ飛ぶ)。
     */
    let focusedBefore: string | null = null;
    const activeNow = this.region.ownerDocument.activeElement;
    if (activeNow instanceof HTMLElement && this.region.contains(activeNow)) {
      focusedBefore = activeNow.closest('[data-pkc-entry]')?.getAttribute('data-pkc-entry') ?? '';
    }

    // 🔑 **面ごと組み直す前に**打ちかけの字を捕まえる(器ごと作り直すので、
    //    `renderMoveBar` の中では**もう読めない**)
    this.captureBarInputs();
    // 🔴 パンくずのパス入力(#1982 A4)も同じ ── 打ちかけの字と焦点を、組み直しをまたいで運ぶ
    const keptCrumb = captureCrumbInput(this.region);
    /**
     * 🔴 **表だけは残して、周りを作り直す**(#1087)。表を外して付け直すと、5,700 行ぶんの
     * スタイル計算とレイアウトを払い直す ── 帯・パンくず・ゴミ箱は小さいので作り直してよい。
     */
    const keptTable = this.table !== null && this.table.parentNode === this.region ? this.table : null;
    if (keptTable === null) {
      this.region.textContent = '';
      this.table = null;
      this.tbody = null;
      this.chunks = [];
      this.mounted = new Set();
      this.rows.clear();
      this.rowSigs.clear();
    } else {
      for (const c of [...this.region.childNodes]) if (c !== keptTable) c.remove();
    }

    // breadcrumb: root / …祖先… / scope
    const crumb = document.createElement('nav');
    crumb.setAttribute('data-pkc-region', 'filer-breadcrumb');
    /**
     * 🔴 **パスはアドレスバーの形**(実機の崩れ。user 指示 2026-11-22)── 段を標準のボタン箱で並べると、下の操作
     *   (「フォルダへ移す…」「中まで全部出す」)と同じ四角に見えて見分けが付かなかった。パスは 1 本の枠(薄い地 + 極細線)の
     *   中に字のリンクで並べ(`ルート › フォルダ名`)、現在地は太字(箱にしない)。押す・落とす(D&D)の働きは今までどおり。
     */
    const path = document.createElement('span');
    path.setAttribute('data-pkc-field', 'crumb-path');
    // 🔴 枠の何も無い所を押す(または焦点を当てて Enter / Space)と、パスを直接打つ入力になる(#1982 A4。binder が受ける)
    path.tabIndex = 0;
    path.title = '何も無い所を押すと、パスを入力して移動できます';
    path.setAttribute('role', 'group');
    path.setAttribute('aria-label', 'パンくず。押すとパスを入力できます');
    crumb.append(path);
    const sep = (): HTMLSpanElement => {
      const x = document.createElement('span');
      x.setAttribute('data-pkc-field', 'crumb-sep');
      x.setAttribute('aria-hidden', 'true');
      x.textContent = '›';
      return x;
    };
    const rootSeg = document.createElement('button');
    rootSeg.type = 'button';
    // ⚠ ルートは**現在地だけ**を戻す(#240 段①)── 直す前は `DESELECT_ENTRY` で
    //    選択ごと捨てており、**ルートに戻ると中央のノートまで閉じて**いた
    rootSeg.setAttribute('data-pkc-action', 'enter-folder');
    // ⚠ パンくずは**出す**ための落とし先(#240 段④)── 上の階層へ戻す唯一の D&D 動線
    rootSeg.setAttribute('data-pkc-drop', 'crumb');
    rootSeg.textContent = 'ルート';
    rootSeg.setAttribute('data-pkc-field', 'crumb-seg');
    if (!scope) rootSeg.setAttribute('aria-current', 'location');
    path.append(rootSeg);
    if (scope) {
      const chain = [
        ...getAncestorFolders(scope.lid, state.entryMetas, state.relations).reverse(),
        scope,
      ];
      for (const seg of chain) {
        path.append(sep());
        // crumb セグメントはそれ自身が entry(folder)を表す要素 ── data-pkc-entry
        // の適用対象(P3-7a 規約が禁じるのは delete / toggle 等の操作ボタン直付け)
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-pkc-entry', seg.lid);
        // パンくずの段は「そこへ入る」── 選ぶ操作ではない(#240 段①)
        btn.setAttribute('data-pkc-action', 'enter-folder');
        btn.setAttribute('data-pkc-drop', 'crumb');
        btn.textContent = seg.title;
        btn.setAttribute('data-pkc-field', 'crumb-seg');
        if (seg === scope) btn.setAttribute('aria-current', 'location');
        // 🔑 作る先はパンくずの現在地で読める(#1982 ③-c ── 案内の文を行から外した代わりに `title` で言う)
        if (seg === scope && scope.archetype !== SMART_ARCHETYPE) btn.title = `新しく作るものは「${seg.title}」に入ります`;
        path.append(btn);
      }
      /**
       * 🔴 **いま入っているフォルダ自身を移す口**(#813、2026-09-09。
       * user 指示「**移動先指定プルダウン邪魔、利便性悪いし整理アプリに移行しよう**」)。
       *
       * ⚠ 帯の `<select>` を外すとき、**そこにしか無かった仕事が 1 つ**あった ──
       *   **いま入っているフォルダ自身を動かす**ことである(中に入ると、その
       *   フォルダの行は表から消えるので、行のメニューでは動かせない)。
       * 🔑 だから**捨てる前に置き直す**(CLAUDE.md「捨てるものの表は、行ごとに
       *   『代わりに何ができるようになるか』を書く」)── 現在地の隣に 1 つ。
       * ⚠ 押し先は既存の `move-to-folder` **1 本**(探して選ぶ窓が出る)──
       *   移す道を 2 通り憶えさせない。⚠ ルートには出さない(移す物が無い)。
       */
      const here = chain[chain.length - 1];
      if (here !== undefined) {
        // 🔴 アイコンだけ(#2177 段 2。標準書 §4.2)── 名前「フォルダへ移す…」は器の中に残す
        const move = markIconOnly(iconButton('move-to-folder', 'フォルダへ移す…'));
        move.setAttribute('data-pkc-field', 'crumb-move');
        move.setAttribute('data-pkc-entry', here.lid);
        move.setAttribute('aria-label', 'フォルダへ移す…');
        move.title = `フォルダへ移す…: いま開いている「${here.title}」を、別のフォルダへ移します`;
        crumb.append(move);
      }
    }
    /**
     * 🔴 **「中まで全部出す」**(#813 段②。🟣 Gemini 裁定 2026-10-01 の C)。
     *
     * 左の列の「一覧」タブを外す前に、**全件を平らに見る道**をこの面に作る。入れると、
     * いま居る場所の下の階層まで平らに出る(ルートで入れれば全件、フォルダの中で入れれば
     * そのフォルダの配下だけ)。切にしておけば、いままでどおり直下だけ。
     * ⚠ **パンくずの帯に置く** ── 「いま居る場所」を言っている同じ帯なので、
     *   何の配下を出しているかが隣で読める。⚠ ルートでも出す(全件を見る入口はルートである)。
     * ⚠ 押した状態は他の入り切りと**同じ器・同じ濃さ**(`buildPressedButton`)。
     * ⚠ スマートフォルダの中は効かない(中身は条件の当たりで、もともと平ら)── そこでは
     *   押しても何も変わらないので出さない(無言の dead click を作らない)。
     */
    if (scope?.archetype !== SMART_ARCHETYPE) {
      /**
       * 🔴 **入れている間の一言**(#1207 I6。🟣 Gemini 裁定 2026-10-01 = A)。
       *
       * 押した状態は端末に憶えるので、**翌日開くと平らなまま**で理由が分からない。
       * 帯の右端の押下表示だけが手がかりだった ── 入っている間は隣に**理由と件数**を言う。
       * ⚠ 数は**いま表に並べている行数**(`list`)── 別に数え直さない(§7)。
       * ⚠ 切れば出ない(器ごと作らない)。
       * ⚠ **一言と押し口は 1 つの塊に入れて右へ寄せる** ── 別々に並べると、列が狭いとき
       *   折り返しで**押し口だけが左の行へ落ちる**(実ブラウザで 251px ずれた)。
       */
      const flat = buildPressedButton({
        action: 'toggle-filer-flatten',
        dataAttr: 'data-pkc-field',
        value: 'filer-flatten',
        label: '中まで全部出す',
        pressed: state.filerFlatten,
        title: state.filerFlatten
          ? '中まで全部出す: いま、下の階層まで平らに出しています。押すと、直下だけに戻します'
          : '中まで全部出す: 押すと、いまいる場所の下の階層まで、全部を平らに並べます',
      });
      /**
       * 🔴 **アイコンだけの入り切り**(#2177 段 2。標準書 §4.2)── 押した状態は `aria-pressed` と形(地)で示す。
       *   名前は器の中に残す(読み上げ・`textContent` の検査はそのまま「中まで全部出す」を読む)。
       */
      const flatLabel = document.createElement('span');
      flatLabel.setAttribute('data-pkc-field', 'label');
      flatLabel.textContent = '中まで全部出す';
      flat.replaceChildren(iconSpan('expand-all'), flatLabel);
      flat.setAttribute('aria-label', '中まで全部出す');
      markIconOnly(flat);
      if (state.filerFlatten) {
        const group = document.createElement('span');
        group.setAttribute('data-pkc-field', 'filer-flatten-group');
        const note = document.createElement('span');
        note.setAttribute('data-pkc-field', 'filer-flatten-note');
        note.textContent = `全部出しています(${list.length} 件)`;
        /**
         * 🔴 **最近開いたノートへの近道を添える**(#1254 §3 改善 B。Gemini 裁定 = a)。
         *
         * > user の物語:一覧のタブが無くなった後、最近開いた順に全部を見るには フォルダ → ルート →
         * > 「中まで全部出す」→ 並び順 の 3 手かかる。**近道の鍵**(最近開いたノートへ移る)は
         * > マニュアルにしか書いていなかった。いま全部を平らに出している人は、まさにその近道が
         * > 欲しい場面なので、この一言の隣で教える。
         * ⚠ 鍵が無ければ添えない({@link recentHintText})。
         */
        const recentText = this.recentHintText();
        /**
         * ⚠ **近道は一言の前**(押下表示の左隣は件数の一言のまま ── `filer-flatten.test.ts` が守る
         *   「一言と押し口は同じ塊の左右」)。列が狭いときは、折り返しで近道が上の行へ回る。
         */
        if (recentText === null) group.append(note, flat);
        else group.append(this.buildRecentHint(recentText), note, flat);
        crumb.append(group);
      } else {
        crumb.append(flat);
      }
    }
    if (keptTable === null) this.region.append(crumb);
    else this.region.insertBefore(crumb, keptTable);
    if (keptCrumb !== null) restoreCrumbInput(path, state, keptCrumb);
    /**
     * 🔴 **語で絞っている間は、一覧のすぐ上に「絞り込み中: ○○ [絞りを外す]」を出す**(Gemini 依頼 65-2、
     *   #1163 のコメント 6145748723 の回答 A)。
     * ⚠ 直す前は「絞りを外す」が **0 件のときだけ**出ていた ── 1 件以上当たっている間は、
     *   外すには探す欄の「×」か Esc しか無く、指で触る端末では Esc の説明が出ない。
     * ⚠ 出すのは**語が在って、1 件以上当たっているとき**だけ(0 件は下の「絞りを外す」が受け持つ。2 つ出さない)。
     *   「>」で始まる語(操作を探す)は絞り込みではないので出さない。種類の札だけのときは見せる語が無いので出さない。
     * ⚠ 受け手は 0 件のときと**同じ `clear-entry-filter`**(受け口を増やさない)。
     */
    if (q !== '' && list.length > 0 && commandQueryOf(state.filterQuery) === null) {
      const line = document.createElement('div');
      line.setAttribute('data-pkc-field', 'filer-filter-line');
      const label = document.createElement('span');
      label.setAttribute('data-pkc-field', 'filer-filter-word');
      label.textContent = `絞り込み中: ${state.filterQuery.trim()}`;
      /**
       * 🔴 **フォルダの中だけを探していることを言う**(依頼 336。Gemini 回答 = A)。
       * ⚠ 語を打つと探すのは「いま居るフォルダの下」だけで、ルートや別のフォルダの一致は出ない。
       *   言わないと、ほかの場所に在るノートが「無い」ように見える。
       */
      if (scope !== null) label.textContent += ` ─ 「${scope.title}」の中を探しています`;
      /**
       * 🔴 **当たった件数を添える**(#1038 C2)。⚠ 表の行を決めた `list` の長さをそのまま使う(数え直さない)。
       *   字は別の要素にして、語の要素(`filer-filter-word`)の字は変えない。
       */
      const count = document.createElement('span');
      count.setAttribute('data-pkc-field', 'filer-filter-count');
      count.textContent = `${list.length} 件`;
      const off = document.createElement('button');
      off.type = 'button';
      off.setAttribute('data-pkc-action', 'clear-entry-filter');
      off.setAttribute('data-pkc-field', 'filer-clear-filter-line');
      off.textContent = '絞りを外す';
      off.title = '絞りを空にして、いまいる場所のノートに戻します';
      line.append(label, count, off);
      if (scope !== null) line.append(this.buildSearchAllButton());
      /**
       * 🔴 **本文のどこに当たったかを見る口**(#2216 の 5)── 左の一覧は題名だけなので、似た題名が並ぶと選べない。
       *   「探す」の面は当たった所の抜粋を出すので、語を運んでそちらを開く(打ち直させない)。
       */
      const page = document.createElement('button');
      page.type = 'button';
      page.setAttribute('data-pkc-action', 'open-search-with-filter');
      page.setAttribute('data-pkc-field', 'filer-search-page');
      page.textContent = '抜粋つきで見る';
      page.title = '同じ語で「探す」を開き、本文の当たった所の抜粋と一緒に並べます';
      line.append(page);
      if (keptTable === null) this.region.append(line);
      else this.region.insertBefore(line, keptTable);
    }
    /**
     * 🔴 **操作の帯は表の「下」に置く**(#240 段①〜③ の実装中に実測で判明)。
     *
     * ⚠ 帯を表の**上**に置くと、**1 回目のクリックで帯が伸びて表が下へずれる** ──
     * 2 回目のクリックは**別の行に落ちる**ので、「2 クリックで開く」も
     * 「素早く 2 回押す」操作も成立しない(実ブラウザで再現。9ms 差の 2 打で
     * `click detail=2` は届いているのに、当たっている要素が違っていた)。
     * 🔑 表を先に置けば、帯が伸び縮みしても**行は動かない**。
     */
    this.moveBar = document.createElement('div');
    this.moveBar.setAttribute('data-pkc-region', 'filer-move');

    let tbody: HTMLTableSectionElement;
    if (keptTable === null || this.tbody === null) {
      const table = document.createElement('table');
      table.setAttribute('data-pkc-region', 'filer-table');
      table.setAttribute('aria-multiselectable', 'true');
      /**
       * 🔴 **表そのものにも焦点を置けるようにする**(2026-08-18 の着地前レビュー 8)。
       * 空のフォルダには置く先の行が無いので、ここが `filer` 文脈の鍵の受け皿になる。
       * ⚠ **`-1`** ── Tab の巡回には入れない(15,000 件の平置きで巡回に入ると
       *   Tab を数千回押すことになる)。⚠ **binder では書かない** ── 直す前は
       *   `focusFirstRow()` の中で付けていたので、**その関数を 1 度通るまで
       *   表に焦点が入らなかった**(= マウスだけの user は鍵の面へ入れない)。
       */
      /**
       * 🔴 **`0`**(2026-08-18)── お知らせで「**マウスを使わずに行までたどり着けます**」と
       * 配ったのに、直す前は表も行も `-1` で **Tab の巡回に入らず**、焦点は
       * マウスで 1 回押さないと作れなかった(= 配った約束が嘘だった)。
       * ⚠ **行は `-1` のまま** ── 15,000 件の平置きを巡回に入れると Tab を数千回
       *   押すことになる。入口は**表 1 つ**で、そこから ↑↓ で送る。
       */
      table.tabIndex = 0;
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      // 🔴 **種別の列は持たない**(P9 段③)。以前は 3 列作って `display: none` で
      //    2 列を畳んでいた ── 見出しが約束した「種別 / 更新日」が**どちらも
      //    画面に出ていなかった**(実測: 幅 0px)。しかも種別が見えないので、
      //    このタブは「一覧」と同じ題名の並びに見えていた(かぶりの実体)。
      //    種別は**行の頭の図案**が示し(一覧と同じ規則)、列は更新日だけ残す
      for (const h of ['名前', '更新日']) {
        const th = document.createElement('th');
        th.textContent = h;
        hr.append(th);
      }
      thead.append(hr);
      const fresh = document.createElement('tbody');
      table.append(thead, fresh);
      this.region.append(table);
      this.table = table;
      this.tbody = fresh;
      this.chunks = [fresh];
      tbody = fresh;
    } else {
      tbody = this.tbody;
    }
    this.reconcileRows(tbody, list, state, parentNames);
    // ⚠ 行数は毎回変わる(絞り込み・平置き)ので、表は持ち越しても印は毎回合わせる
    if (this.table !== null) {
      if (list.length > GRID_ROW_THRESHOLD) this.table.setAttribute('data-pkc-grid', '');
      else this.table.removeAttribute('data-pkc-grid');
    }
    /**
     * 🔴 **本文の当たりを 200 件で切ったら、そう言う**(#813 段③-a。一覧タブの
     *   `entry-list-more` をここへ移した)。
     *
     * ⚠ worker は最初から `truncated` を返しているのに、**フォルダの表は読んでいなかった**
     *   ── 201 件目からのノートは user から見て「無い」に読める(§1「無言の欠落」)。
     *   一覧を外すと、この知らせを言える面が**1 つも無くなる**ので、先に移す。
     * 🔑 数は出さない(worker は真偽しか返さない)。「200 件より多く」で止め、次に
     *   何をすればよいか(語を足す)を書く。⚠ 表の**後ろ**に置く(行を探す目線の手前に置かない)。
     */
    if (state.searchHitsTruncated) {
      const more = document.createElement('p');
      more.setAttribute('data-pkc-field', 'filer-more');
      more.textContent = '200 件より多く一致しました。語を足して絞ってください';
      this.region.append(more);
    }
    // ⚠ 帯は**表の後**(上の注記)── 選んだ瞬間に行が動かないようにする
    this.region.append(this.moveBar);
    this.renderMoveBar(state, scope);
    // 🔴 見えている高さが低いと、貼り付いた帯が行を覆って押せない ── 高さが足りるときだけ貼り付ける(bar-stick.ts)
    this.stopBarStick?.();
    const scroller = this.region.closest<HTMLElement>('[data-pkc-region="browse-host"]');
    this.stopBarStick = scroller === null ? null : watchBarStick(this.moveBar, scroller);

    if (list.length === 0) {
      const empty = document.createElement('p');
      empty.setAttribute('data-pkc-field', 'filer-empty');
      // ⚠ 「空」と「絞り込みで消えた」を混ぜない(ランチャーと同じ理由)
      // ⚠ 種類の札だけで 0 件のときも「絞り込み」と言う(「空です」では外す口と食い違う)
      const filtering = q !== '' || state.kindFilter.size > 0 || state.labelFilter !== null;
      /**
       * 🔴 **本文の結果がまだ / 失敗のときは「無い」と言い切らない**(#1087)── 題名に当たらない語は、
       *   本文の結果が返るまで 0 件に見える。失敗したときは、題名だけで探したことを言う。
       */
      // ⚠ 「>」で始まる語(操作を探す)は本文を探さない ── 返事が来ないので「探しています」で止めない
      const smartInside = scope !== null && scope.archetype === SMART_ARCHETYPE;
      const smartHit = smartInside ? (state.smartHits.get(scope.lid) ?? null) : null;
      const smartEmpty: string | null =
        smartHit === null || smartHit.failed
          ? null
          : isSmartEmpty(smartHit.spec)
            ? 'まだ条件がありません。上の「タグ」に入れて「条件に追加」を押してください'
            : '条件に合うノートがありません(条件を外すか、別のタグにしてみてください)';
      const bodyPending =
        q !== '' && commandQueryOf(state.filterQuery) === null && state.searchHitsQuery !== state.filterQuery;
      empty.textContent =
        filtering
          ? q !== '' && state.searchHitsFailed
            ? '題名に一致するものはありません(本文は探せませんでした。語を入力し直すと、もう一度探します)'
            : bodyPending
              ? '本文を探しています…'
              : q !== '' && scope !== null && !smartInside
                ? 'このフォルダの中には見つかりません'
                : '絞り込みに一致するものがありません'
          : scope
            ? smartEmpty !== null
              ? smartEmpty
              : 'このフォルダは空です'
            : 'まだ何もありません';
      // 🔴 スマートフォルダの中では「空です」と言わない(#1087)── 上の条件バーと二重になり、
      //   「ここへ入れられる」と読める。集めている間・失敗は帯が言うので、ここは黙る。
      if (!(smartInside && smartEmpty === null && !filtering)) this.region.append(empty);
      /**
       * 🔴 **絞りで 0 件になったときは、その場で外せる**(#813 段③-a。一覧タブの
       *   「絞りを外す」をここへ移した ── 連絡先・音/動画の面と同じ受け手)。
       * ⚠ 自分が打っていない語(タグの札を押した直後)が探す欄に入っていることがあり、
       *   戻し方が画面から読み取れないので、**行き止まりに説明だけを貼らない**。
       * ⚠ 出すのは「語か種類の札が在る」ときだけ(外す物が無いのに出すと dead click)。
       */
      if (filtering) {
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.setAttribute('data-pkc-action', 'clear-entry-filter');
        clear.setAttribute('data-pkc-field', 'filer-clear-filter');
        clear.textContent = '絞りを外す';
        clear.title = '絞りを空にして、いまいる場所のノートに戻します';
        this.region.append(clear);
        // 🔴 フォルダの中を探して 0 件のとき、ほかの場所に在るかもしれない(依頼 115-3 / 336)
        if (q !== '' && scope !== null && commandQueryOf(state.filterQuery) === null)
          this.region.append(this.buildSearchAllButton());
      }
      /**
       * 🔴 **本当に 1 件も無いときだけ、次の一手を出す**(#722 P2-13)。
       *
       * ⚠ 絞り込みで消えたとき(`q !== ''`)は出さない ── ノートは在るので
       *   「作る」は的外れであり、要るのは絞りを外すことである。
       * ⚠ フォルダの中(`scope`)でも出さない ── 空なのはこのフォルダだけで、
       *   「取り込む」の行き先はここではない(既存の字がその 2 つを見分けている)。
       */
      if (!filtering && !scope) this.region.append(emptyStartActions());
    }

    // ── ゴミ箱(P5b)── filer の常設導線。一覧は明示ロード(SHOW_TRASH)
    const trashBar = document.createElement('div');
    trashBar.setAttribute('data-pkc-region', 'filer-trash');
    if (!state.trashPanel) {
      // 🔴 閉じた状態の印(実機の重複。user 指示 2026-11-22)── 左端の縦のバー(パソコンの幅)にゴミ箱が常設されている間は、
      //   ここの「ゴミ箱を開く」を CSS が隠す(スマホの幅はバーが無いので出す)。開いた中身の一覧は今までどおり出す
      trashBar.setAttribute('data-pkc-trash-closed', '');
      const open = document.createElement('button');
      open.type = 'button';
      open.setAttribute('data-pkc-action', 'show-trash');
      open.textContent = 'ゴミ箱を開く';
      trashBar.append(open);
    } else {
      const head = document.createElement('div');
      const label = document.createElement('span');
      label.textContent =
        state.trashPanel.items.length === 0
          ? 'ゴミ箱は空です'
          : `ゴミ箱 ${state.trashPanel.items.length} 件`;
      const close = document.createElement('button');
      close.type = 'button';
      close.setAttribute('data-pkc-action', 'hide-trash');
      close.textContent = 'ゴミ箱を閉じる';
      head.append(label, close);
      if (state.trashPanel.items.length > 0) {
        const purge = document.createElement('button');
        purge.type = 'button';
        purge.setAttribute('data-pkc-action', 'purge-trash');
        purge.textContent = 'ゴミ箱を空にする';
        markVariant(purge, 'danger');
        head.append(purge);
      }
      trashBar.append(head);
      const ul = document.createElement('ul');
      for (const t of state.trashPanel.items) {
        const li = document.createElement('li');
        li.setAttribute('data-pkc-trash-entry', t.entryLid);
        /**
         * 🔴 **日時が何の日時かを言う**(依頼 68-2)。出るのはゴミ箱へ移した時点の**最後の記録**の時刻
         * (`deleteEntry` が移す直前の本文を履歴に 1 件積む。直前の保存と同じ本文なら、その保存の時刻)。
         * 字が無いと「移した日」と「最後に書いた日」のどちらにも読める。
         */
        const text = document.createElement('span');
        text.textContent = `${t.title ?? '(無題)'}(${
          archetypeLabel(t.archetype ?? '')
        } / 最後の記録 ${formatStoredStamp(t.createdAt)})`; // 🔴 端末の時刻で(DB の字は UTC)。⚠ 字を足した理由は下
        const restore = document.createElement('button');
        restore.type = 'button';
        restore.setAttribute('data-pkc-action', 'restore-trash');
        restore.setAttribute('data-pkc-rev-id', t.revId);
        restore.setAttribute('data-pkc-trash-lid', t.entryLid);
        restore.textContent = 'ゴミ箱から戻す';
        /**
         * 🔴 **1 件だけ完全に消す**(台帳 #1852 G2 / 依頼 301 A)。⚠ 直す前は「ゴミ箱を空にする」(全部)しか無く、
         *   人に見せたくないノート 1 件を消すには、戻したいノートまで道連れだった。押し口は上の「空にする」と同じ
         *   `purge-trash`(行の `data-pkc-trash-lid` を持つ回だけ 1 件)── 確認は同じく先に出る。
         */
        const purgeOne = document.createElement('button');
        purgeOne.type = 'button';
        purgeOne.setAttribute('data-pkc-action', 'purge-trash');
        purgeOne.setAttribute('data-pkc-trash-lid', t.entryLid);
        purgeOne.textContent = '完全に消す';
        markVariant(purgeOne, 'danger');
        li.append(text, restore, purgeOne);
        ul.append(li);
      }
      trashBar.append(ul);
    }
    this.region.append(trashBar);

    /**
     * 🔴 組み直しで落ちた焦点を戻す(上の `focusedBefore` の注記)。規則は 3 つ:
     *
     * ① **同じ行が在れば、そこへ戻す**(ただの再描画では焦点を動かさない)
     * ② **現在地が変わったなら、1 行目へ**(移った先の先頭 ── OS のファイラ)
     * ③ **それ以外で行が消えたなら、表そのものへ**(鍵は生きるが、
     *    **押していない行に枠を置かない**)
     *
     * ⚠ ①③ を分けずに「無ければ 1 行目」と書いて実機で踏んだ:
     * 印を消すだけの再描画で焦点が**別の行へ移り**、その状態の Enter が
     * 「フォルダを開く」ではなく「**そのノートを開く**」になっていた
     * (焦点の足跡で確認: `TR#folder` → `TR#別のノート` → `DIV@detail`)。
     * 🔑 焦点は**進む操作の対象**なので、勝手に移すと**別のものが開く**。
     */
    if (focusedBefore !== null) {
      const sameRow = focusedBefore === '' ? undefined : this.rows.get(focusedBefore);
      const firstRow = scopeChanged
        ? this.region.querySelector<HTMLElement>('[data-pkc-region="filer-table"] tbody tr[data-pkc-entry]')
        : null;
      const back =
        sameRow ??
        firstRow ??
        this.region.querySelector<HTMLElement>('[data-pkc-region="filer-table"]');
      // 🔑 持ち越した行に焦点が在るままなら触らない(`focus()` は見える位置へ動かす ── #1087)
      //    ⚠ 「行の中の欄」(名前の打ち替え)に焦点が在るときも同じ ── 行へ焦点を奪い返さない
      const active = this.region.ownerDocument.activeElement;
      // 🔴 帯の欄(条件・まとめて付けるタグ)へ `restoreBarInputs` が焦点を戻した回も同じ(#1955)── 表へ奪い返すと、
      //    空の欄を押した直後の組み直しで、そのあと打つ字が表の鍵(行の移動)に化ける
      const inBar = active instanceof Node && this.moveBar !== null && this.moveBar.contains(active);
      // 🔴 パンくずのパス入力に焦点が在る回も同じ(#1982 A4。打っている最中に表へ奪い返さない)
      const inCrumb = active instanceof HTMLElement && active.getAttribute('data-pkc-field') === CRUMB_INPUT_FIELD;
      if (back !== null && !inBar && !inCrumb && !(active instanceof Node && back.contains(active))) back.focus();
    }
    /**
     * ⚠ **描いた直後に焦点と全選択**(#215。2 ペインの `renderRows` と同じ)── これが無いと、
     * 押した直後に user が自分でクリックし直す羽目になる(OS のファイラは打てる状態で出る)。
     * ⚠ 上の焦点の戻しより**後**に置く ── 前に置くと、戻しが行へ焦点を奪い返す。
     */
    /**
     * 🔴 **始まった回だけ**(#1087 のレビュー)。行を持ち越すようになったので、打っている最中の
     * 再描画でも欄は生きている ── 毎回 `select()` すると、次の打鍵が打ちかけの字を置き換える。
     */
    if (state.renamingLid === null) this.renameFocused = null;
    else if (state.renamingLid !== this.renameFocused) {
      const input = this.region.querySelector<HTMLInputElement>('[data-pkc-field="row-rename"]');
      // ⚠ 欄がまだ出ていない回(別のフォルダへ入る前)は印を付けない ── 出た回に当てる
      if (input !== null) {
        this.renameFocused = state.renamingLid;
        input.focus();
        input.select();
      }
    }
    return true;
  }
}

/**
 * 🔴 **左の一覧の行を、組まれていなければ組んでから引く**(#1087 台帳④)。
 * 格子(行が多い一覧)は画面に見えている塊だけ行を組むので、↑↓・先頭/末尾・頁送り・「開いている行を見える所へ」は
 * 行の要素を引く前にこれを通す。表が無い・その行が表に出ていないときは `null`。
 * ⚠ 組んだ塊は次のスクロールで外れうる ── 引いたらすぐ使う(焦点・位置合わせ)。
 */
export function mountFilerRow(root: ParentNode, lid: string): HTMLElement | null {
  const table = root.querySelector<HTMLElement>('[data-pkc-region="filer-table"]');
  if (table === null) return null;
  const req: FilerMountRequest = { lid, row: null };
  table.dispatchEvent(new CustomEvent<FilerMountRequest>(FILER_MOUNT_EVENT, { bubbles: true, detail: req }));
  return req.row;
}

