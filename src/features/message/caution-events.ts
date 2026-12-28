/**
 * 🔴 **メッセージの種類「注意」として積む出来事**(設計 doc `ui-total-design-2026-09.md` §7、
 * #1017。種類の定義は「注意 = user がすることがある」)。
 *
 * 型(`MessageKind` の `caution`)は段②a から在ったが、**積む出来事が 0 件**だった。
 * 次の 2 つを「注意」にする(画面下の 1 行は今までどおり出す ── 積む先を足すだけ):
 *
 * 1. **保存先の空きが少ない**(起動のとき 1 度だけ言う。`quota-watch.ts`)
 * 2. **別のタブ・ウィンドウが同じノートを編集中**(編集を始めようとして断られた)
 *
 * ⚠ **pure module**(browser API を持たない)。判断(どの出来事が「注意」か)をここに
 *   寄せる ── `main.ts` はどの test からも実行されないので、そこに判断を書かない
 *   (CLAUDE.md §2「どの test からも実行されない file に判断を書かない」)。
 * ⚠ 「問題」(操作が通らなかった)との境は **この 2 件だけ**を名指しする。
 *   他の `OP_FAILED` は今までどおり「問題」のまま。
 */
import { DIAGRAM_EXPORT_FAIL_HEAD } from '../error-text';
import { CORRUPT_REFUSAL } from '../storage/db-corruption';
import { quotaBootNotice, type QuotaEstimate } from '../storage/quota-watch';
import { WRITE_QUOTA_REFUSAL, WRITE_QUOTA_REFUSAL_BODY_SAVE, WRITE_QUOTA_REFUSAL_EDITING } from '../storage/write-quota';
import type { MessageKind } from './message-log';
import { TRASH_CYCLE_REASON } from '../relation/tree';
import { WORKSPACES_REMAIN_MESSAGE } from '../storage/workspace-guard';

/**
 * 編集に入ろうとして、別のタブ・ウィンドウが握っていたときの断り文。
 * ⚠ 画面に出る字の**正本はここ 1 か所**(`binder.ts` が `OP_FAILED` に載せ、
 *   `messageKindForOpError` が同じ値で「注意」かを見分ける ── 2 か所に書くと
 *   片方だけ直した日に「注意」から外れる)。
 */
export const EDIT_ELSEWHERE_ERROR =
  'このノートは別のタブまたはウィンドウで編集中です(そちらを閉じるか保存してください。そのタブがもう無いときは、数分たつと編集できます)';

/**
 * `OP_FAILED` の文を、積むときの種類へ。
 * ⚠ 既定は「問題」。「注意」になるのは `EDIT_ELSEWHERE_ERROR` だけ
 *   (user が別のタブで保存すれば済む ── 操作が壊れたのではない)。
 */
export function messageKindForOpError(error: string): MessageKind {
  if (error === EDIT_ELSEWHERE_ERROR) return 'caution';
  // 🔴 「いまは○○できません」の断りは、不具合ではなく次の手を言う字 ── 「結果」に溜める(未読に数えない。台帳 #1852 束 L1、依頼 80-4)
  if (isBlockedRefusal(error)) return 'result';
  return 'problem';
}

/**
 * 🔴 **「いまは○○できません: 理由」の断りか**(台帳 #1852 束 L1、依頼 80-4)。
 * 編集中・取り込み中などで押せないボタンを押したときの文(`blockedActionNote` の理由つき)。
 * ⚠ 字の頭で見分ける ── 「いまは」で始まり、先頭の 40 字の内に「ません」が在るものだけ。
 */
export function isBlockedRefusal(text: string): boolean {
  return /^いまは.{1,30}?ません/.test(text.slice(0, 48));
}

/**
 * 🔴 **アプリが書いた断り文の全文**(#1087 M6)── ボタン名の「…」が潰れないよう、頭として通す。
 * ⚠ 正本は各所の `OP_FAILED` の字(`binder.ts` の並べ替え / `app-state.ts` の「すべて置換」 / `main.ts` の添付)。
 *   同じ字を `tests/features/caution-events.test.ts` が各 file の中身と突き合わせる。
 * ⚠ user の入力は入れない(固定の字だけ)。
 */
export const APP_REFUSAL_LITERALS: readonly string[] = [
  '並べ替えは「自分で並べた順」のときだけ効きます(探す欄の隣の「一覧の並び順」を「自分で並べた順」にしてください)',
  '「すべて置換」は編集中のノートでだけ使えます(「ノートを編集する」を押してから)',
  '添付が見つかりません(「使われていない添付を消す」で消えた可能性があります)',
];

/**
 * 🔴 **アプリが書いた固定の文の頭**(#1087)── `sanitizeMessageText` の `fixedHead` へ渡す。
 * 先頭が一致するあいだは括弧の潰しも 80 字の切りも掛けない(案内のボタン名と「次にすること」を残す)。
 * ⚠ 一致しない文(生の例外が前に付く・他の断り)は今までどおり潰して切る。
 * ⚠ `CORRUPT_REFUSAL` は後ろに `(op で検出: 生の例外)` が続きうる ── 続きの側は潰す・切るが効く。
 */
export function fixedHeadOfOpError(error: string): string {
  for (const head of [EDIT_ELSEWHERE_ERROR, WRITE_QUOTA_REFUSAL, WRITE_QUOTA_REFUSAL_BODY_SAVE, WRITE_QUOTA_REFUSAL_EDITING, CORRUPT_REFUSAL, DIAGRAM_EXPORT_FAIL_HEAD, ...APP_REFUSAL_LITERALS]) {
    if (error.startsWith(head)) return head;
  }
  return '';
}

/**
 * 🔴 **アプリが書いた断りの理由(文の終わり)**(#2309、外部レビュー Q-025)── `sanitizeMessageText` の `fixedTail` へ渡す。
 * ⚠ worker などが投げる断りは、`store-effects.ts` で「「題名」をフォルダへ移せませんでした(画面は元の場所に戻しました): 」の
 *   ような前置きの**後ろ**に付く。頭の表(`fixedHeadOfOpError`)は文の頭と一致したときだけ効くので、前置きと合わせて
 *   80 字を超えると、詳細メッセージ画面では「次にすること」が切れていた(ゴミ箱を通る輪の断りで、画面で確認)。
 * 🔑 上限と括弧の潰しは外さない ── 通すのはこの表の字そのものだけ。前置き(題名などが入りうる)は今までどおり潰して切る。
 * ⚠ 抜けの見張り: worker 側(`src/adapter/platform`)で投げる、差し込みの無い日本語の断りのうち 44 字以上(最も長い前置き
 *   約 36 字の後ろで 80 字を超える物)は全部ここに載せる ── `tests/features/refusal-tail.test.ts` が数える。
 */
export const APP_REFUSAL_REASONS: readonly string[] = [
  TRASH_CYCLE_REASON,
  WORKSPACES_REMAIN_MESSAGE,
  WRITE_QUOTA_REFUSAL,
  WRITE_QUOTA_REFUSAL_BODY_SAVE,
  WRITE_QUOTA_REFUSAL_EDITING,
  CORRUPT_REFUSAL,
  'フォルダへの所属を書き込めませんでした(同じ番号が既に使われています)。ウィンドウを 2 つ開いている場合は 1 つ閉じて、もう一度お試しください。',
  '移そうとした先が、移すフォルダの中に入っています(別のウィンドウで先に移されたかもしれません)。画面を読み込み直してから、もう一度お試しください。',
  '自分のファイルを書く: 保管先が ETag を返しません(保管先の CORS の設定で ETag を見せるようにしてください)',
  'このタブの PKC3 が古いままのため、.sqlite を DuckDB で調べられません。再読み込みしてください',
  '除いたデータの検索用の記録を片付けられませんでした。人に渡す画像は書き出していません(元のデータは変わりません)',
  'export default でコンポーネントを書くか、App という名前のコンポーネントを書いてください',
  '差分ファイルが、アプリ自身のノート(システム領域)を書き換えようとしています。取り込みを中止しました',
  'DB 画像は :memory: にしか流し込めません(memory: true と一緒に渡すこと)',
  'このバージョンでは DuckDB の結果をファイルに書き出せません。再読み込みしてください',
];

const REASONS_LONGEST_FIRST = [...APP_REFUSAL_REASONS].sort((a, b) => b.length - a.length);

/** `OP_FAILED` の字の終わりが、アプリが書いた断りの理由か(#2309)。⚠ 理由の途中で終わる字・後ろに字が続く字は通さない。 */
export function fixedTailOfOpError(error: string): string | undefined {
  return REASONS_LONGEST_FIRST.find((r) => error.endsWith(r));
}

/**
 * 🔴 **メッセージへ積む字**(#1087)。画面の 1 行(`state.error`)はそのままでよいが、集積地には
 * 図の書き出しの失敗の**原文を積まない**(mermaid の構文エラーは図の原文の一部を引用する)── 固定の先頭だけにする。
 */
export function messageTextOfOpError(error: string): string {
  return error.startsWith(DIAGRAM_EXPORT_FAIL_HEAD) ? DIAGRAM_EXPORT_FAIL_HEAD : error;
}

/** 積む 1 件(`MessagePost.post` へそのまま渡せる形)。 */
export interface CautionPost {
  readonly kind: 'caution';
  /** 出所(固定の機能名。user の入力は含めない)。 */
  readonly source: string;
  readonly text: string;
  /** 固定の文なので、全文を括弧の潰し・字数の切りから外す。 */
  readonly fixedHead: string;
}

/**
 * 保存先の空きが少ないとき(危ない段のときだけ)、積む 1 件を返す。
 * ⚠ **画面下の 1 行と同じ字**にする(2 本の文を持たない)。ok / 読めない端末は
 *   `null`(黙る ── 嘘の警告を積まない)。
 */
export function quotaCaution(est: QuotaEstimate): CautionPost | null {
  const text = quotaBootNotice(est);
  return text === '' ? null : { kind: 'caution', source: 'quota', text, fixedHead: text };
}

/**
 * 🔴 **書込の途中でタブが閉じても元へ戻す仕組みが、働いていない**(#1218 F1)。
 *
 * 保存先(OPFS)の接続で `xCheckReservedLock` の差し替え(`reserved-lock.ts`)が
 * 当たらなかったとき、大きな書込の途中でタブが殺されると**次に開けなくなりうる**。
 * ⚠ **黙って素通りさせない** ── 備えが効いていないことを user が知らないと、
 *   「大きな取り込みの最中にタブを閉じない」という自衛の手がかりが無い。
 *
 * ⚠ 言うのは **OPFS で開けた回の、差し替えが当たらず、上流も直っていない**ときだけ。
 *   `:memory:`(持ち歩ける 1 枚の HTML / 退避した回)は巻き戻しの話が無いので黙る
 *   (退避した回は別の 1 行が既に言っている)。
 */
export const RESERVED_LOCK_CAUTION_TEXT =
  '書き込みの途中でタブが閉じたときに元へ戻す仕組みが、このブラウザでは働いていません。大きな取り込みや索引の整理の最中は、タブを閉じないでください';

export function reservedLockCaution(init: {
  vfs: 'opfs-sahpool' | 'memory';
  reservedLockPatched: boolean;
  reservedLockUpstreamFixed: boolean;
}): CautionPost | null {
  if (init.vfs !== 'opfs-sahpool') return null;
  if (init.reservedLockPatched || init.reservedLockUpstreamFixed) return null;
  return { kind: 'caution', source: 'storage', text: RESERVED_LOCK_CAUTION_TEXT, fixedHead: RESERVED_LOCK_CAUTION_TEXT };
}

/** 断りの字に入れる題名の長さの上限(長い題名で札の 2 行が埋まらない)。 */
const MOVE_REFUSED_TITLE_MAX = 24;

/**
 * 🔴 **移動を断られた時の字**(#2323、外部レビュー Q-048)── 断られた物の題名を「」で頭に置く。
 * ⚠ 直す前は「フォルダへの所属を変えられませんでした(画面は元の場所に戻しました): …」だけで、まとめて移して 2 件断られると
 *   同じ字が 2 回並び、どれが断られたか分からなかった(続けて移した時も、前の移動の断りか後の移動の断りか迷う)。
 * 🔑 詳細メッセージ画面の記録では「」の題名は「…」に伏せられ、終わりの理由(次にすること)は残る(`refusal-tail.test.ts`)。
 * 題名が空なら題名を置かない。
 * @param rolledBack 画面を元へ戻したか(続けて移した分が返事待ちなら偽。Q-049)
 */
export function moveRefusedText(title: string, reason: string, rolledBack = true): string {
  const q = quotedTitle(title);
  const name = q === '' ? '' : `${q}を`;
  // 🔴 続けて移した、あとの移動がまだ返事待ちの時は画面を動かさない(Q-049)── 「元の場所に戻しました」と言わない
  const screen = rolledBack ? '画面は元の場所に戻しました' : '画面は、続けて移した分の結果に合わせます';
  return `${name}フォルダへ移せませんでした(${screen}): ${reason}`;
}

/**
 * 断りの字に置く題名(「」つき・長ければ切る)。空なら `''`。
 * ⚠ 1 つの文に題名を 2 つ置くときは、間をつなぎの語(「から」「へ」など ── `message-log.ts` の `CONNECTOR_GAP_RE`)だけにする。
 *   それ以外の字を挟むと、詳細メッセージ画面の記録で 2 つの題名と間の字が 1 つの「…」に潰れる(中身を出さない側の規則)。
 */
export function quotedTitle(title: string): string {
  const t = Array.from(title.trim());
  return t.length === 0 ? '' : `「${headTitle(t)}」`;
}

/** 題名を断りの字の長さに切った形(「」なし)。`quotedTitle` にもう一度通しても変わらない。 */
function headTitle(points: readonly string[]): string {
  return points.length > MOVE_REFUSED_TITLE_MAX ? `${points.slice(0, MOVE_REFUSED_TITLE_MAX).join('')}…` : points.join('');
}

/** 尻尾形の頭と終わりの字数(合わせて `…` を含め 24 字 ── `quotedTitle` で切られない)。 */
const TAIL_FORM_HEAD = 10;
const TAIL_FORM_TAIL = 13;

/**
 * 🔴 **一緒に移した物の断りの字が同じにならない題名**(#2353、外部レビュー Q-057 の残り)。
 * ⚠ 題名は 24 字で切るので、頭の 24 字が同じ 2 件を断られると、同じ赤い字が 2 回並んだ。
 * 🔑 まず全員を今の形(頭の 24 字＋…)で作り、**同じ字になった物だけ**頭 10 字＋…＋終わり 13 字(尻尾形)に替える。
 *   尻尾形にしても同じなら今の形のまま出す。⚠ いつも尻尾形にはしない ── 14 字目だけ違う 2 件は今の形で見分けられるのに、
 *   尻尾形では同じ字になる。
 * ⚠ 字数はコードポイントで数える(絵文字を半分に切らない)。返す字は `quotedTitle` に通しても変わらない。
 */
export function distinctRefusalTitles(titles: readonly string[]): string[] {
  const points = titles.map((t) => Array.from(t.trim()));
  const heads = points.map(headTitle);
  const seen = new Map<string, number>();
  for (const h of heads) seen.set(h, (seen.get(h) ?? 0) + 1);
  const tails = points.map((p, i) =>
    (seen.get(heads[i]!) ?? 0) > 1 && p.length > MOVE_REFUSED_TITLE_MAX
      ? `${p.slice(0, TAIL_FORM_HEAD).join('')}…${p.slice(-TAIL_FORM_TAIL).join('')}`
      : null,
  );
  const tailSeen = new Map<string, number>();
  for (const t of tails) if (t !== null) tailSeen.set(t, (tailSeen.get(t) ?? 0) + 1);
  return heads.map((h, i) => {
    const t = tails[i];
    return t !== null && t !== undefined && (tailSeen.get(t) ?? 0) === 1 ? t : h;
  });
}

/**
 * 🔴 **ゴミ箱へ移すのを断られた時の字**(#2351、外部レビュー Q-057)── 移動(#2323、Q-048)と同じく、断られた物の題名を頭に置く。
 * ⚠ 直す前は「ゴミ箱へ移せませんでした(再読み込みすると元に戻ります): …」だけで、まとめて移して 2 件断られると同じ字が 2 回並んだ。
 */
export function trashRefusedText(title: string, reason: string, rolledBack = false): string {
  const q = quotedTitle(title);
  // 🔴 断られたら一覧へ戻す(#2382)。戻せる姿を持たない時だけ、今までどおり再読み込みを案内する
  return `${q === '' ? '' : `${q}を`}ゴミ箱へ移せませんでした(${rolledBack ? '一覧に戻しました' : '再読み込みすると元に戻ります'}): ${reason}`;
}

/**
 * 🔴 **名前の変更を断られた時の字**(#2351)── 画面の題名は新しいまま(再読み込みで戻る)なので、置くのは**新しい名前の 1 つ**。
 * ⚠ 前置きは「フォルダへ移す」の断りと同じくらいの長さに収める(記録では後ろの理由まで含めて 80 字で切る)。
 */
export function renameRefusedText(newTitle: string, reason: string, rolledBack = false): string {
  const q = quotedTitle(newTitle);
  // 🔴 断られたら画面の名前を戻す(#2382)。あとの改名が返事待ちの時は戻さない(あとの改名の結果で決まる)
  return `${q === '' ? '名前' : `${q}に名前`}を変えられませんでした(${rolledBack ? '画面の名前も元に戻しました' : '再読み込みで元の名前に戻ります'}): ${reason}`;
}

/** 🔴 **種類の変更を断られた時の字**(#2351)。 */
export function kindRefusedText(title: string, reason: string): string {
  const q = quotedTitle(title);
  return `${q === '' ? '' : `${q}の`}種類を変えられませんでした: ${reason}`;
}

/** 🔴 **つながりの追加・削除を断られた時の字**(#2351)。2 つの題名の間は「から」だけ。 */
export function relationRefusedText(fromTitle: string, toTitle: string, removing: boolean, reason: string): string {
  const a = quotedTitle(fromTitle);
  const b = quotedTitle(toTitle);
  const what = a !== '' && b !== '' ? `${a}から${b}へのつながり` : 'つながり';
  return `${what}を${removing ? '消せません' : '保存できません'}: ${reason}`;
}

/** 🔴 **並べ替えを断られた時の字**(#2351)── 動かした物の題名(2 件以上なら「ほか N 件」)。 */
export function reorderRefusedText(titles: readonly string[], reason: string, rolledBack = false): string {
  const q = quotedTitle(titles[0] ?? '');
  const rest = titles.length > 1 ? `ほか ${titles.length - 1} 件` : '';
  // 🔴 断られたら画面の並びを戻す(#2382 / Q-056)
  return `${q === '' ? '' : `${q}${rest}の`}並べ替えを保存できませんでした${rolledBack ? '(画面の並びも元に戻しました)' : ''}: ${reason}`;
}

/** 🔴 **並べ替えで物が見つからなかった時の字**(#2351)── 内部の ID ではなく題名で言う。 */
export function reorderMissingText(title: string): string {
  const q = quotedTitle(title);
  return q === '' ? '並べ替え: ノートが見つかりません' : `並べ替え: ${q}が見つかりません(別のタブで消されたかもしれません)`;
}

/**
 * 🔴 **書けたかまだ分からない時の字**(#2326、外部レビュー Q-046)── 2 枚目のタブで、メインのタブの返事が上限までに来なかった時。
 * ⚠ 「変えられませんでした」とは言わない(頼んだ物はメインのタブに並んでいて、後から実行される)。画面は戻さず、返事が来たら合わせる。
 * @param what 何の操作か(「「題名」の移動」など)
 * @param vacuum 本体のタブが保存領域を縮めている最中か(終わると保存されると言い切れる。依頼 359)
 */
export function notYetSavedText(what: string, vacuum: boolean): string {
  const why = vacuum
    ? '本体のタブで保存領域を縮めています。終わると保存されます'
    : 'メインのタブから応答がありません。画面はこのままにして、返事が来たら合わせます';
  return `${what}は、まだ保存を確かめられていません(${why})`;
}
