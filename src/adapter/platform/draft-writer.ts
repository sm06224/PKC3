/**
 * 編集中の字を、この端末に控える(#1376)。判断は `@features/draft/draft-recovery.ts`、
 * 置き場は `draft-store.ts`。ここは「いつ控え、いつ消すか」の配線だけを持つ。
 *
 * - 編集に入ったノートごとに 1 つの控え。打鍵が止まって 1 秒(打ち続けても 5 秒)で書く。
 * - 🔴 **保存(確定)で消すのは、disk に届いてから**(`openBody.persisted` が確定した本文になったとき)。
 *   確定した瞬間に消すと、書込が落ちた回に字がどこにも残らない。
 * - **取り消し**は消す。ただし**戻して入った回の取り消しは消さない**(「やめる」を押しただけで、
 *   戻した字を二度と戻せなくしない)。
 * - 🔴 **まだ答えていない控え(起動の 1 行)があるノートは、上書きしない**(`isPending`)。
 *   1 行を無視してそのノートを打つと、1 秒後に古い控えが新しい字で置き換わってしまう。
 * - 本文が編集に入ったときと同じに戻ったら(打って消した)控えも消す。
 * - ページを離れる・隠れるときは待っている分を書く(書き終わる保証はない ── 保険である)。
 *
 * ⚠ 題名は編集欄(`editor-title`)にだけ在り、確定まで state に写らない。そのため
 *   `input` を document で拾い、控えるときに欄の値を読む。
 */
import type { Dispatcher } from '../state/dispatcher';
import { isCodeDraft, type AppState, type PartialDraft } from '../state/app-state';
import {
  DraftThrottle,
  countLineBlock,
  fingerprint,
  fitsDraft,
  sameDraftPart,
  type DraftClock,
  type DraftPart,
  type DraftRecord,
} from '@features/draft/draft-recovery';
import { withFrontmatterOf } from '@features/markdown/frontmatter';
import { DRAFT_NOT_KEPT_NOTICE } from '@features/message/app-fixed-text';
import type { DraftStore } from './draft-store';
/**
 * 🔴 **追記欄の字を、別のノートの預かりに入れ替えた**合図(#2303、外部レビュー Q-042)。撃つのは `append-box.ts`(`detail.lid` =
 *   入れ替えた先のノート)。書き手はこれを聞いて、欄の字をそのノートの字として控え直す / 印を差し替える。
 * ⚠ `input` にしない ── 打った扱いになり、空の欄で控えを消す道へ入る(移った先の控えを消す)。
 */
export const APPEND_SWAPPED_EVENT = 'pkc-append-swapped';

export interface DraftWriterDeps {
  dispatcher: Dispatcher;
  store: DraftStore;
  cid: string;
  /** このタブの印(控えに書く)。 */
  tab: string;
  clock: DraftClock;
  /** 題名の編集欄の値(欄が無ければ `null`)。 */
  readTitle(): string | null;
  /**
   * そのノートに、まだ答えていない控え(起動の 1 行)があるか。在れば上書きしない。
   * `append` = 追記欄の控え(依頼 330。全文編集の控えとは別に数える)。
   */
  isPending?(lid: string, append?: boolean): boolean;
  /** 編集が終わった。`committed` = 保存で終えた(取り消しではない)。 */
  onEnded?(lid: string, committed: boolean): void;
  /**
   * 🔴 章の欄 / コード枠の欄に打っている字(#1728)。欄の字は state に写らない(`cell-input.ts` と同じ規律)ので、
   * 欄そのものから読む。欄が無ければ `null`。省略 = 欄の控えは取らない。
   */
  readPartText?(): string | null;
  /**
   * 🔴 **1 面の書き方で開いている行の欄の打ちかけを継ぎ足した本文**(#1163 依頼 248)。⚠ 行の欄の字は確定まで state に無い。
   *   行の欄が開いていなければ `null`(state の本文を使う)。省略 = 行の打ちかけは控えない。
   */
  readRowBody?(): string | null;
  /** `input` の対象が 1 面の書き方の行の欄か。 */
  isRowInput?(el: Element): boolean;
  /**
   * 🔴 **「控えていません」を知らせる口**(#2297、外部レビュー Q-040)。⚠ 種類は「注意」で出す(呼び側が渡す)──
   *   「結果」だと約 6 秒で消え、未読にも数えないので、目を離していると気づく手がかりが残らなかった。
   *   注意なら札は約 10 秒で、メッセージのボタンの未読に数えられ、読むまで残る(前の控えに答えれば片づく知らせ)。
   *   省略 = `OP_NOTICE`(結果)で出す(test 用)。
   */
  notifyNotKept?(text: string): void;
  /**
   * 🔴 **控えられているかの印**(#2301、外部レビュー Q-040 の残り + Q-041)。書くと決めるたびに呼ぶ(同じ値でも呼ぶ ──
   *   印を置く画面が描き直されても、次に打てば戻る)。`reason` が `null` = 控えられている(または打った字が無い)。
   *   `slot` = 印を置く欄(`edit` = 全文の編集 / 章・コード枠の欄、`append` = 追記欄)。省略 = 印を出さない(test 用)。
   * ⚠ 出す条件は理由ごとに並べない ──「打った字があり、控えが書けていない」1 つ。理由は字を選ぶためだけに渡す。
   */
  onKeepState?(slot: KeepSlot, reason: NotKeptReason | null): void;
  /** `input` の対象が章の欄 / コード枠の欄か。 */
  isPartInput?(el: Element): boolean;
  /**
   * 戻して入った欄か(#1728)。そうなら、やめる / 保存で**誰の控えでも**消す
   * (戻した控えは死んだタブが書いた物 ── 自分の控えだけ消すと、やめても残る)。
   */
  isRestoring?(lid: string): boolean;
  /**
   * 🔴 **書込の列が済んだ後の、disk のそのノートの本文**(#1087、複数タブの見直し)。
   * ⚠ 保存の確認(`persisted`)は**開いているノート**でしか届かない ── 確認の前に別のノートへ移ると、
   *   保存済みの控えが消えずに残り、次の起動で「保存していない編集」として出ていた。
   *   移った後はこれで disk を読み、保存した字と同じなら控えを消す。省略 = 従来どおり待つだけ。
   */
  readDiskBody?(lid: string): Promise<string | null>;
  /**
   * 🔴 **追記欄に打っている字**(依頼 330)。欄が無ければ `null`。省略 = 追記欄の控えは取らない。
   * ⚠ 追記欄の字も state に写らない(送るまでノートに書かない)ので、欄そのものから読む。
   */
  readAppendText?(): string | null;
  /** `input` の対象が追記欄か。 */
  isAppendInput?(el: Element): boolean;
  /** `input` / `pagehide` を拾う先。省略 = `document` / `window`。 */
  doc?: Document;
  win?: Window;
}

/**
 * 🔴 **書込の列が済むのを待ってから disk を読む口**(`readDiskBody` の中身。#1087)。
 * ⚠ 待たずに読むと、まだ列に残っている保存より先に古い本文を読み、保存済みの控えを残してしまう。
 *   `main.ts` の配線は test から実行されないので、順番はここに置いて test する。
 */
export function readAfterSettle(
  settle: () => Promise<void>,
  read: (lid: string) => Promise<string | null>,
): (lid: string) => Promise<string | null> {
  return async (lid) => {
    await settle();
    return read(lid);
  };
}

/**
 * 🔴 **控えていないことを知らせる字**(#2289、外部レビュー Q-037)。答えていない控えがあるノートは、書き手が上書きしない
 *   (わざと ── `draft-recovery-2026-10.md`)。控えの決まりは変えず、知らせるだけ(1 回の編集で 1 度)。
 * ⚠ 字の正本は `app-fixed-text.ts`(メッセージに積むとき、ボタン名の「戻す」「消す」を伏せない。#2297)。
 */
export { DRAFT_NOT_KEPT_NOTICE };

/** 控えられない理由(#2301)。`pending` = 答えていない前の控え / `too-big` = 2 MB を超えた / `failed` = 控えの保存先に書けなかった。 */
export type NotKeptReason = 'pending' | 'too-big' | 'failed';
/** 印を置く欄(#2301)。 */
export type KeepSlot = 'edit' | 'append';

/**
 * 🔴 **2 MB を超えて控えないことを知らせる字**(#2301、外部レビュー Q-041)。直す前は黙って控えを消していた
 *   (控えない決まりはマニュアルにあるが、その場では分からなかった)。⚠「戻す」「消す」では片づかないので、その字は使わない。
 */
export const DRAFT_TOO_BIG_NOTICE =
  'このノートは本文が 2 MB を超えているため、いま打っている字は控えていません(保存すれば字は残ります)';
/**
 * 🔴 **控えの保存先に書けなかったことを知らせる字**(#2301、外部レビュー Q-041)。直す前は書込の失敗を黙って捨てていた
 *   (`enqueue` の `catch`)。編集は止めない。次に書けたら印は消える。
 */
export const DRAFT_WRITE_FAILED_NOTICE =
  '控えの保存先に書けなかったため、いま打っている字は控えていません(保存すれば字は残ります。書けるようになったら控えます)';

/** 理由ごとの知らせの字。 */
export function notKeptNotice(reason: NotKeptReason): string {
  return reason === 'pending' ? DRAFT_NOT_KEPT_NOTICE : reason === 'too-big' ? DRAFT_TOO_BIG_NOTICE : DRAFT_WRITE_FAILED_NOTICE;
}

export interface DraftWriter {
  /** 待っている書込が全部済むまで待つ(test 用)。 */
  settled(): Promise<void>;
  dispose(): void;
}

interface Session {
  readonly lid: string;
  /** 編集に入ったときの disk の本文の指紋。 */
  readonly base: string;
  /** 編集に入ったときの本文(取り消しで戻る先)。 */
  readonly startBody: string;
  /** 編集に入ったときの題名。 */
  readonly startTitle: string;
  /** 戻して入った回(入った瞬間に本文が基準と違う)。 */
  readonly restored: boolean;
  /** 最後に見た題名の欄の値。 */
  lastTitle: string;
}

/** 開いている欄の身元(控えに書く物)。 */
export function partOf(d: PartialDraft): DraftPart {
  return isCodeDraft(d)
    ? {
        kind: 'code',
        line: d.line,
        openLine: d.openLine,
        quote: d.quote,
        original: d.original,
        // 🔴 どの枠かを確かめる物差しも控える(#2253)── 古い版で開いた欄(持たない)はそのまま省く
        ...(d.count !== undefined ? { count: d.count } : {}),
        ...(d.index !== undefined ? { index: d.index } : {}),
        ...(d.path !== undefined ? { path: d.path } : {}),
        ...(d.pathCount !== undefined ? { pathCount: d.pathCount } : {}),
        ...(d.pathIndex !== undefined ? { pathIndex: d.pathIndex } : {}),
      }
    : {
        kind: 'section',
        heading: d.heading,
        original: d.original,
        ...(d.count !== undefined && d.index !== undefined ? { count: d.count, index: d.index } : {}),
      };
}

interface PartSession {
  readonly lid: string;
  readonly part: DraftPart;
  /** 開いたときの本文(保存で変わったかを見る)。 */
  readonly startBody: string | null;
  /** 最後に見た保存中の印。 */
  saving: boolean;
  /** 最後に読んだ欄の字。 */
  lastText: string | null;
}

export function connectDraftWriter(deps: DraftWriterDeps): DraftWriter {
  const { dispatcher, store, cid, tab } = deps;
  const doc = deps.doc ?? document;
  const win = deps.win ?? window;
  let session: Session | null = null;
  let lastBody: string | null = null;
  let partSession: PartSession | null = null;
  /** 保存で終えて、disk に届くのを待っている控え(lid → 確定した本文)。 */
  const awaitingDisk = new Map<string, { body: string; adopted: boolean }>();
  /**
   * 🔴 追記欄の打ちかけ(依頼 330)。`input` で拾った**ノートと字の組**を持つ ── 書くときに欄を読み直さない
   *   (1 秒のあいだに別のノートへ移ると、前のノート宛ての字が、移った先の欄の字で置き換わる)。
   */
  let appendPending: { lid: string; text: string } | null = null;
  /** 追記欄の控えを書いたノート(送れたら消すために覚える)。 */
  const appendWritten = new Set<string>();
  /** 最後に見た「直前の追記」(通った印)。 */
  let lastAppendSeen: AppState['lastAppend'] = dispatcher.getState().lastAppend;
  let chain: Promise<void> = Promise.resolve();
  const enqueue = (job: () => Promise<void>): void => {
    // 失敗は黙って諦める(控えは保険。編集を止めない)
    chain = chain.then(job).catch(() => {});
  };

  /** 控えていないと知らせたノート(1 回の編集で 1 度。編集が終わったら忘れる)。 */
  /**
   * ⚠ 追記欄の分は別に覚える(#2293、外部レビュー Q-038)── 同じ鍵だと、追記欄で知らせた後は全文の編集でも知らせず、
   *   追記が通った後の次の追記でも知らせなかった。追記欄の分は追記が通ったら忘れる(`trackAppend`)。
   */
  /** ⚠ 理由ごとに 1 度(#2301)── 答えていない控えで知らせた後に 2 MB を超えた等は、別の理由として知らせる。 */
  const warnedNotKept = new Map<string, Set<NotKeptReason>>();
  const warnNotKept = (lid: string, append = false, reason: NotKeptReason = 'pending'): void => {
    const k = append ? `${lid}\u0000append` : lid;
    const said = warnedNotKept.get(k) ?? new Set<NotKeptReason>();
    if (said.has(reason)) return;
    said.add(reason);
    warnedNotKept.set(k, said);
    const text = notKeptNotice(reason);
    if (deps.notifyNotKept !== undefined) deps.notifyNotKept(text);
    else dispatcher.dispatch({ type: 'OP_NOTICE', message: text });
  };

  /**
   * 🔴 **印の世代**(#2301)。書くと決めるたび・編集が終わるたびに進める ── 書込の結果(成功 / 失敗)は、出した後に
   *   別の決め事(打って消した / 編集が終わった)が無かったときだけ印へ映す(遅れて着いた失敗で、終わった編集に印を出さない)。
   */
  const keepSeq: Record<KeepSlot, number> = { edit: 0, append: 0 };
  const keepState = (slot: KeepSlot, reason: NotKeptReason | null): number => {
    keepSeq[slot] += 1;
    deps.onKeepState?.(slot, reason);
    return keepSeq[slot];
  };
  /** 控えを書く。書けたら印を消し、書けなければ印を出して 1 度知らせる(#2301 Q-041 ── 直す前は失敗を黙って捨てていた)。 */
  const putDraft = (slot: KeepSlot, rec: DraftRecord): void => {
    // ⚠ 書く前に印を消さない(書けないままの間、打つたびに印が点滅する)── 結果が着いてから映す
    keepSeq[slot] += 1;
    const seq = keepSeq[slot];
    enqueue(async () => {
      try {
        await store.put(rec);
        if (keepSeq[slot] === seq) deps.onKeepState?.(slot, null);
      } catch {
        if (keepSeq[slot] !== seq) return;
        deps.onKeepState?.(slot, 'failed');
        warnNotKept(rec.lid, slot === 'append', 'failed');
      }
    });
  };

  /** 章の欄 / コード枠の欄の控えを書く(#1728)。 */
  const writePart = (): void => {
    const st = dispatcher.getState();
    const ps = partSession;
    if (ps === null || st.sectionDraft == null || st.sectionDraft.lid !== ps.lid) return;
    const text = deps.readPartText?.() ?? ps.lastText;
    // 🔴 答えていない控えが在るノートは触らない(全文編集と同じ)── 打った字があれば、控えていないと知らせる(#2289)
    if (deps.isPending?.(ps.lid) === true) {
      const typed = text !== null && text !== ps.part.original;
      keepState('edit', typed ? 'pending' : null);
      if (typed) warnNotKept(ps.lid);
      return;
    }
    if (text === null) return;
    ps.lastText = text;
    if (text === ps.part.original || !fitsDraft(text, '')) {
      // 打って消した / 大きすぎる ── 古い控えを残すと「戻す」で新しい字が失われて見える
      const tooBig = text !== ps.part.original;
      keepState('edit', tooBig ? 'too-big' : null);
      if (tooBig) warnNotKept(ps.lid, false, 'too-big');
      enqueue(() => store.remove(cid, ps.lid, tab));
      return;
    }
    const rec: DraftRecord = {
      cid,
      lid: ps.lid,
      body: text,
      title: '',
      base: fingerprint(ps.part.original),
      at: deps.clock.now(),
      tab,
      part: ps.part,
    };
    putDraft('edit', rec);
  };

  /** 追記欄の控えを書く / 消す(依頼 330)。⚠ 全文編集・章の欄とは独立 ── 別の鍵で持つ。 */
  const writeAppend = (): void => {
    const p = appendPending;
    if (p === null) return;
    appendPending = null;
    // 🔴 答えていない追記の控えが在るノートは触らない(全文編集と同じ)── 打った字があれば知らせる(#2289)
    if (deps.isPending?.(p.lid, true) === true) {
      keepState('append', p.text !== '' ? 'pending' : null);
      if (p.text !== '') warnNotKept(p.lid, true);
      return;
    }
    if (p.text === '' || !fitsDraft(p.text, '')) {
      keepState('append', p.text !== '' ? 'too-big' : null);
      if (p.text !== '') warnNotKept(p.lid, true, 'too-big');
      // 空にした / 大きすぎる ── 古い控えを残すと「戻す」で新しい字が失われて見える。
      // ⚠ 戻した控えは別のタブが書いた物 ── 自分の字を消した回は誰の控えでも消す
      appendWritten.delete(p.lid);
      enqueue(() => store.remove(cid, p.lid, undefined, true));
      return;
    }
    appendWritten.add(p.lid);
    // 🔴 控えた時点で、打った字の行の塊が本文に何回あったか(#2263)── 「送った」を字の一部の一致で読まない
    const ob = dispatcher.getState().openBody;
    const rec: DraftRecord = {
      cid,
      lid: p.lid,
      body: p.text,
      title: '',
      base: '',
      at: deps.clock.now(),
      tab,
      append: true,
      ...(ob !== null && ob.lid === p.lid ? { seen: countLineBlock(ob.body, p.text) } : {}),
    };
    putDraft('append', rec);
  };

  const write = (): void => {
    writeAppend();
    if (partSession !== null) {
      writePart();
      return;
    }
    const st = dispatcher.getState();
    if (session === null || st.phase !== 'editing' || !st.openBody) return;
    if (st.openBody.lid !== session.lid) return;
    const lid = session.lid;
    // 🔴 行の欄に打ちかけがあれば、それを継ぎ足した本文を控える(#1163 依頼 248)
    // 🔴 行の欄の本文は frontmatter を外した物 ── 付け直さないと「戻す」→保存で前書きが消える(#2252)
    // 🔴 読むのは「答えていない控え」の判定より先(#2292、外部レビュー Q-037 の残り)── 後に読むと、1 画面の編集で
    //   行の欄に打っている間は打った字が本文に入っておらず、「打っていない」と読んで知らせなかった
    const row = deps.readRowBody?.() ?? null;
    const body = row === null ? st.openBody.body : withFrontmatterOf(st.openBody.body, row);
    const title = deps.readTitle() ?? session.lastTitle;
    session.lastTitle = title;
    const unchanged = body === st.openBody.baseline && title === session.startTitle;
    // 🔴 答えていない控えが在るノートは触らない(古い控えを残す)── 打った字があれば、控えていないと知らせる(#2289)
    if (deps.isPending?.(lid) === true) {
      keepState('edit', unchanged ? null : 'pending');
      if (!unchanged) warnNotKept(lid);
      return;
    }
    if (unchanged || !fitsDraft(body, title)) {
      // 打って消した / 大きすぎる ── 古い控えを残すと「戻す」で新しい字が失われて見える
      keepState('edit', unchanged ? null : 'too-big');
      if (!unchanged) warnNotKept(lid, false, 'too-big');
      enqueue(() => store.remove(cid, lid, tab));
      return;
    }
    const rec: DraftRecord = {
      cid,
      lid,
      body,
      title,
      base: session.base,
      at: deps.clock.now(),
      tab,
    };
    putDraft('edit', rec);
  };

  const throttle = new DraftThrottle(deps.clock, write);

  /** 編集が終わった。`st` は終わった後の state。 */
  const end = (st: AppState): void => {
    if (session === null) return;
    const s = session;
    session = null;
    warnedNotKept.delete(s.lid);
    keepState('edit', null);
    throttle.cancel();
    // 🔴 待っていた書込が追記欄の分も運んでいたなら、取り消さずに予約し直す(依頼 330)
    if (appendPending !== null) throttle.touch();
    const o = st.openBody;
    const bodyCommitted = lastBody !== null && lastBody !== s.startBody && o?.lid === s.lid && o.baseline === lastBody;
    const titleCommitted =
      s.lastTitle !== s.startTitle && st.entryMetas.get(s.lid)?.title === s.lastTitle;
    const committed = bodyCommitted || titleCommitted;
    if (committed) {
      // 🔴 disk に届くまで消さない(下の `settleAwaiting`)
      // 戻して入った回は、起動で聞いた別タブ(死んだタブ)の控えを引き取っている ── 誰の控えでも消す
      awaitingDisk.set(s.lid, { body: o?.lid === s.lid && bodyCommitted ? lastBody! : s.startBody, adopted: s.restored });
    } else if (!s.restored) {
      // 取り消し(または何も打たずに終えた)── 消す。戻して入った回は消さない
      enqueue(() => store.remove(cid, s.lid, tab));
    }
    deps.onEnded?.(s.lid, committed);
  };

  /**
   * disk を読みに行った lid(**1 つの保存につき 1 回だけ**読む)。⚠ 合わなかったときに消さないと、
   *   以後の状態の変化のたびに読み直しが飛ぶ(打つたびに worker を叩く)。次の編集で消す。
   * ⚠ 合わなかった控えは**残す**(保存が落ちた / 後から再送で通った回も、次の起動で聞かれるだけで、
   *   字は失われない ── 消す側へ倒さない)。
   */
  const checking = new Set<string>();

  /** 保存した本文が disk に届いたら控えを消す。 */
  const settleAwaiting = (st: AppState): void => {
    for (const [lid, { body, adopted }] of awaitingDisk) {
      if (st.openBody?.lid === lid && st.openBody.persisted === body) {
        awaitingDisk.delete(lid);
        enqueue(() => (adopted ? store.remove(cid, lid) : store.remove(cid, lid, tab)));
        continue;
      }
      // 🔴 そのノートを離れた後は、確認が画面に届かない ── disk を読んで確かめる(`readDiskBody`)
      if (st.openBody?.lid !== lid && deps.readDiskBody !== undefined && !checking.has(lid)) {
        checking.add(lid);
        void deps
          .readDiskBody(lid)
          .then((disk) => {
            const still = awaitingDisk.get(lid);
            // ⚠ 待っている間に同じノートの次の編集が始まったら触らない(控えは新しい編集のもの)
            if (disk === body && still !== undefined && still.body === body) {
              awaitingDisk.delete(lid);
              enqueue(() => (adopted ? store.remove(cid, lid) : store.remove(cid, lid, tab)));
            }
          })
          .catch(() => {
            /* 読めなければ控えを残す(消す側へ倒さない) */
          });
      }
    }
  };

  /**
   * 欄の控えの出入り(#1728)。⚠ 欄は全文編集と同時には開かない(`OPEN_*_DRAFT` は phase が ready のときだけ)。
   * 欄が閉じたら控えを消す ── 保存は ack が disk に着いてから閉じる(`SECTION_SAVED`)ので「保存が着いた」と同じ、
   * やめるも消す。🔴 ただし**別の場所の操作で閉じられた**(ノートが切り替わった / 消えた)ときは消さない
   * (打った字が、知らせの後どこにも残らなくなる)。
   */
  const trackPart = (st: AppState): void => {
    const d = st.sectionDraft;
    if (d != null && st.phase !== 'editing') {
      const part = partOf(d);
      const ps = partSession;
      if (ps !== null && ps.lid === d.lid && sameDraftPart(ps.part, part)) {
        ps.saving = d.saving;
        return;
      }
      endPart(st);
      partSession = { lid: d.lid, part, startBody: st.openBody?.body ?? null, saving: d.saving, lastText: null };
      return;
    }
    endPart(st);
  };
  const endPart = (st: AppState): void => {
    const ps = partSession;
    if (ps === null) return;
    partSession = null;
    warnedNotKept.delete(ps.lid);
    keepState('edit', null);
    throttle.cancel();
    // 🔴 待っていた書込が追記欄の分も運んでいたなら、取り消さずに予約し直す(依頼 330)
    if (appendPending !== null) throttle.touch();
    const closedBySystem = !(st.selectedLid === ps.lid && st.entryMetas.has(ps.lid));
    const committed =
      !closedBySystem && ps.saving && st.openBody?.lid === ps.lid && st.openBody.body !== ps.startBody;
    if (!closedBySystem) {
      const adopted = deps.isRestoring?.(ps.lid) === true;
      enqueue(() => (adopted ? store.remove(cid, ps.lid) : store.remove(cid, ps.lid, tab)));
    }
    deps.onEnded?.(ps.lid, committed);
  };

  /**
   * 🔴 追記が通ったら、そのノートの追記欄の控えを消す(依頼 330)。⚠ 通ったかは `lastAppend` の入れ替わりで見る
   *   (`ENTRY_APPENDED` だけが作る。失敗・強制解放は触らない ── 字が欄に残る回は控えも残す)。
   */
  const trackAppend = (st: AppState): void => {
    if (st.lastAppend === lastAppendSeen) return;
    const landed = st.lastAppend;
    lastAppendSeen = landed;
    if (landed === null) return;
    const lid = landed.lid;
    warnedNotKept.delete(`${lid}\u0000append`);
    keepState('append', null);
    if (appendPending?.lid === lid) appendPending = null;
    if (!appendWritten.delete(lid)) return;
    enqueue(() => store.remove(cid, lid, undefined, true));
  };

  const onState = (st: AppState): void => {
    trackAppend(st);
    trackPart(st);
    if (st.phase === 'editing' && st.openBody) {
      const o = st.openBody;
      if (session === null || session.lid !== o.lid) {
        end(st);
        const startTitle = st.entryMetas.get(o.lid)?.title ?? '';
        session = {
          lid: o.lid,
          base: fingerprint(o.baseline),
          startBody: o.baseline,
          startTitle,
          restored: o.body !== o.baseline,
          lastTitle: startTitle,
        };
        awaitingDisk.delete(o.lid); // 次の編集が始まった ── 控えは新しい編集のもの。前の保存の到着では消さない
        checking.delete(o.lid);
        lastBody = o.body;
        // 戻して入った回は、入った瞬間から控えを持つ(まだ打っていなくても落ちうる)
        if (o.body !== o.baseline) throttle.touch();
        return;
      }
      if (o.body !== lastBody) {
        lastBody = o.body;
        throttle.touch();
      }
      return;
    }
    // 確定・取り消し・別のノートへ ── 編集が終わった
    end(st);
    lastBody = null;
    settleAwaiting(st);
  };
  const off = dispatcher.onState(onState);

  const onInput = (ev: Event): void => {
    const t = ev.target as HTMLElement | null;
    if (t !== null && deps.isAppendInput?.(t) === true) {
      const lid = dispatcher.getState().selectedLid;
      const text = deps.readAppendText?.() ?? null;
      if (lid !== null && text !== null) {
        appendPending = { lid, text };
        throttle.touch();
      }
      return;
    }
    if (partSession !== null && t !== null && deps.isPartInput?.(t) === true) {
      partSession.lastText = deps.readPartText?.() ?? partSession.lastText;
      throttle.touch();
      return;
    }
    // 🔴 1 面の書き方の行の欄 ── 打つたびに控えの時計を進める(#1163 依頼 248)
    if (session !== null && t !== null && deps.isRowInput?.(t) === true) {
      throttle.touch();
      return;
    }
    if (session !== null && t?.getAttribute?.('data-pkc-field') === 'editor-title') {
      session.lastTitle = deps.readTitle() ?? session.lastTitle;
      throttle.touch();
    }
  };
  doc.addEventListener('input', onInput, true);
  /**
   * 🔴 **追記欄の字がノートの移動で入れ替わった**(#2303、外部レビュー Q-042)。直す前は、印を出し入れするのが「打った後・
   *   書けた後・追記が通った時」だけで、(1) 移った先の空の欄に前のノートの印が残り、(2) 移った先で打つと印が消え、元のノートへ
   *   戻って欄に字が戻っても(控えは無いのに)印が出なかった。入れ替わった時に、欄の字をそのノートの字として決め直す。
   * ⚠ 空の欄では控えを消さない(打って消したのではない ── 移った先の控えを消さない)。前のノートの待っている書込は先に書く。
   */
  const onAppendSwap = (ev: Event): void => {
    const lid = (ev as CustomEvent<{ lid?: unknown }>).detail?.lid;
    if (typeof lid !== 'string') return;
    const text = deps.readAppendText?.() ?? null;
    if (text === null) return;
    if (appendPending !== null && appendPending.lid !== lid) writeAppend();
    if (text === '') {
      if (appendPending?.lid === lid) appendPending = null;
      keepState('append', null);
      return;
    }
    appendPending = { lid, text };
    writeAppend();
  };
  doc.addEventListener(APPEND_SWAPPED_EVENT, onAppendSwap, true);
  const onHide = (): void => {
    if (doc.visibilityState === 'hidden') throttle.flush();
  };
  doc.addEventListener('visibilitychange', onHide);
  const onPageHide = (): void => throttle.flush();
  win.addEventListener('pagehide', onPageHide);

  // いま既に編集中なら(接続が遅れた)そのまま追う
  onState(dispatcher.getState());

  return {
    settled: async () => {
      await chain;
    },
    dispose: () => {
      off();
      throttle.cancel();
      doc.removeEventListener('input', onInput, true);
      doc.removeEventListener(APPEND_SWAPPED_EVENT, onAppendSwap, true);
      doc.removeEventListener('visibilitychange', onHide);
      win.removeEventListener('pagehide', onPageHide);
    },
  };
}
