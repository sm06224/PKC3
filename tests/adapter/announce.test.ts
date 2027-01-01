/** @vitest-environment happy-dom */
/**
 * 🔴 **起動したときのお知らせ**(P11 段⑤。user 指示 2026-08-07
 * 「PKC3 にも PKC2 のようにお知らせポップアップをつけてください」)。
 *
 * ## この test が守るもの
 *
 * - **未読が在るときだけ出る**(空の枠を残さない / 読んだ物を出し直さない)
 * - 🔴 **`notices` / `update` の行に相乗りしない**(裁定 Q5)── 相乗りすると、
 *   取込のたびに読む前に消え、更新の案内と重なる
 * - 🔴 **「今後は出さない」に戻し道がある**(設定の「表示」)── 戻せない導線を作らない
 * - 🔴 **帯から切った設定が、設定画面に映る** ── 器は 1 度しか組まないので、
 *   映さないと古い値が見える(CLAUDE.md「設定画面の値の同期」)
 */
import { createHash } from 'node:crypto';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { createAnnounce, announceServices } from '../../src/adapter/ui/render/announce';
import { appMessagePost } from '../../src/adapter/platform/message-post';
import { SettingsRenderer } from '../../src/adapter/ui/render/settings';
import {
  NoticeStore,
  appNoticeStore,
  type NoticeStorage,
} from '../../src/adapter/platform/notice-store';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { stripComments } from '../helpers/css-blocks';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import type { Dispatcher } from '../../src/adapter/state/dispatcher';
import { initialState } from '../../src/adapter/state/app-state';
import {
  NOTICES,
  NOTICE_KEEP_MAX,
  NOTICE_SEEN_MAX,
  NOTICE_SHOW_MAX,
  recentNotices,
  type Notice,
} from '../../src/features/notice/notice-log';

/**
 * 既定は「初めてではない」端末(既読の記録が空の配列で在る)。⚠ 記録がまったく無いと「初めて開いた」になり、
 * お知らせを出さずに読んだことにする(台帳 #1852 束 L2、依頼 96-1)── 初めての端末は `memory(true)`。
 */
function memory(firstRun = false): NoticeStorage {
  const data: Record<string, string> = firstRun ? {} : { 'pkc3.notices.seen': '[]' };
  return {
    get: (k) => data[k] ?? null,
    set: (k, v) => {
      data[k] = v;
    },
    remove: (k) => {
      delete data[k];
    },
  };
}

const NOTES: readonly Notice[] = [
  { id: '2026-08-08-b', title: '新しい方', items: ['あたらしい話'] },
  { id: '2026-01-01-a', title: '古い方', items: ['ふるい話'] },
];

let region: HTMLElement;
beforeEach(() => {
  document.body.textContent = '';
  region = document.createElement('section');
  region.hidden = true;
  document.body.append(region);
  // 🔴 「配信」の冪等(段②b、`deliverOnce`)は real の localStorage を使う ──
  //   test 間で state が漏れないよう、毎回まっさらにする
  localStorage.clear();
});

describe('お知らせの帯', () => {
  /** 画面に出ている お知らせの id(0 件なら空)。 */
  const onScreen = (): string[] =>
    [...region.querySelectorAll('[data-pkc-announce]')].map(
      (e) => e.getAttribute('data-pkc-announce') ?? '',
    );

  /**
   * 🔴 **出すのは 1 件だけ**(#475、2026-08-27 の実機検証レポート #16)。
   *
   * ⚠ 直す前は未読を**全部積んで**いた ── 初回起動の user は未読が登記表の全数
   * (最大 10 件)なので、必ず `max-height: 30vh` に当たり、
   * 「**箱が大きいのに一度に 1 件しか読めない**」形だった。
   *
   * 🔑 ここで見るのは 3 つ:**1 件だけ出る / 新しい順 / 送ると次が出る**。
   * ⚠ 「1 件だけ」だけを見ると、**常に同じ 1 件を出し続ける**実装で通る ──
   *   送った先が**別の id** であることまで見る。
   */
  it('🔴 出るのは 1 件だけ ── 新しい順に、送ると次が出る', () => {
    const a = createAnnounce(region, new NoticeStore(memory()), NOTES);
    a.present();
    expect(region.hidden, '出ていない').toBe(false);
    expect(onScreen(), '1 件ずつではない(積んでいる)').toEqual(['2026-08-08-b']);
    expect(region.textContent, '本文が出ていない').toContain('あたらしい話');
    // ⚠ 閉じたら二度と読めない、と思わせない
    // 🔴 #1017 段③-2:一覧の入口はシステムへ移した(ヘルプではない)
    expect(region.textContent, 'あとから読める場所を書いていない').toContain('システム');

    a.next();
    expect(onScreen(), '送っても次が出ない').toEqual(['2026-01-01-a']);
    expect(region.textContent, '次の本文が出ていない').toContain('ふるい話');
    // 🔑 **送っただけでは畳まない**(畳むのは「閉じる」と、残り 0 件のときだけ)
    expect(region.hidden, '送っただけで帯が消えた').toBe(false);
  });

  /**
   * 🔴 **既定は 1〜2 行のバー**(#2159 §7。実機の報告「起動直後、お知らせが本文上に大きく表示され本文確認を遮る」)。
   * - 畳んだバー: 件数・題名・「詳しく見る」・次へ・閉じる。箇条書きと一覧への導線・「今後は出さない」は隠す
   * - 「詳しく見る」で開き、もう一度押すと畳む(片道にしない)。開閉では既読にしない
   * - 送っても開いたまま / 閉じて出し直すと畳んだバーへ戻る
   */
  it('🔴 既定は畳んだバー ──「詳しく見る」で開き、もう一度押すと畳む(既読にしない)', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, NOTES);
    a.present();
    const q = (sel: string): HTMLElement => region.querySelector<HTMLElement>(sel)!;
    const toggle = (): HTMLElement => q('[data-pkc-action="toggle-announce"]');
    expect(region.getAttribute('data-pkc-announce-expanded')).toBe('false');
    expect(q('[data-pkc-field="announce-headline"]').textContent, 'バーに題名が出ていない').toBe('2026-08-08 新しい方');
    expect(q('[data-pkc-field="announce-body"]').hidden, '畳んでいるのに中身が出ている').toBe(true);
    expect(q('[data-pkc-field="announce-foot"]').hidden).toBe(true);
    // 畳んでいても閉じる・次へはバーに在る(閉じる手を中へ隠さない)
    for (const act of ['dismiss-announce', 'next-announce']) {
      expect(q(`[data-pkc-action="${act}"]`).closest('[data-pkc-field="announce-title"]'), `${act} がバーに無い`).not.toBeNull();
    }
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().getAttribute('aria-controls')).toBe(q('[data-pkc-field="announce-body"]').id);
    expect(toggle().textContent).toBe('詳しく見る');

    toggle().focus();
    a.toggle();
    expect(region.getAttribute('data-pkc-announce-expanded')).toBe('true');
    expect(q('[data-pkc-field="announce-body"]').hidden).toBe(false);
    expect(q('[data-pkc-field="announce-foot"]').hidden).toBe(false);
    expect(q('[data-pkc-action="open-system-notices"]').closest('[hidden]')).toBeNull();
    expect(q('[data-pkc-action="mute-announce"]').closest('[hidden]')).toBeNull();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement, '開いたら焦点が落ちた(鍵で戻せない)').toBe(toggle());
    expect(store.seenIds(), '開いただけで既読にした').toEqual([]);

    // 送っても開いたまま
    a.next();
    expect(onScreen()).toEqual(['2026-01-01-a']);
    expect(q('[data-pkc-field="announce-body"]').hidden, '送ったら畳まれた').toBe(false);

    a.toggle();
    expect(q('[data-pkc-field="announce-body"]').hidden, 'もう一度押しても畳めない(片道)').toBe(true);
    expect(toggle().textContent).toBe('詳しく見る');

    // 閉じて出し直すと畳んだバーから
    a.toggle();
    a.hide();
    a.present();
    expect(region.getAttribute('data-pkc-announce-expanded')).toBe('false');
  });

  it('🔴 「詳しく見る」は binder から services へ届く(押し所の配線)', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, NOTES);
    a.present();
    const root = document.createElement('div');
    document.body.append(root);
    root.append(region);
    const stop = bindActions(root, { onState: () => () => {} } as unknown as Dispatcher, announceServices(a, store));
    region.querySelector<HTMLElement>('[data-pkc-action="toggle-announce"]')!.click();
    expect(region.querySelector<HTMLElement>('[data-pkc-field="announce-body"]')!.hidden, '押しても開かない').toBe(false);
    region.querySelector<HTMLElement>('[data-pkc-action="toggle-announce"]')!.click();
    expect(region.querySelector<HTMLElement>('[data-pkc-field="announce-body"]')!.hidden, 'もう一度押しても畳めない').toBe(true);
    expect(store.seenIds()).toEqual([]);
    stop();
  });

  /**
   * 🔴 **送るのは「その 1 件だけ」を既読にする。**
   * ⚠ ここを `shown` 全部にすると、1 回押しただけで残り全部が消える ──
   *   user は 1 件しか読んでいないのに、9 件が黙って既読になる。
   */
  it('🔴 送ると、いま出ている 1 件だけが既読になる', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, NOTES);
    a.present();
    a.next();
    expect(store.seenIds(), '読んでいない分まで既読にした').toEqual(['2026-08-08-b']);
  });

  /** 🔴 最後の 1 件を送ったら畳む(空の枠を残さない)。 */
  it('🔴 最後の 1 件を送ると、帯が畳まれる', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, NOTES);
    a.present();
    a.next();
    // ⚠ 空振り防止 ── ここで既に畳まれていたら、下の assert は自明に通る
    expect(region.hidden, '2 件目が出ていない(前提が崩れている)').toBe(false);
    a.next();
    expect(region.hidden, '最後まで送っても帯が残っている').toBe(true);
    expect([...store.seenIds()].sort(), '全部を読んだのに既読になっていない').toEqual(
      NOTES.map((n) => n.id).sort(),
    );
  });

  /**
   * 🔴 **帯が出した登記表が、そのまま既読の席を守る側へ渡る**
   * (2026-08-29 の変異試験 M7 が SURVIVED で教えた)。
   *
   * ⚠ 既定の配線では帯が出すのも席を守るのも `NOTICES` なので、**渡し忘れても
   *   結果が同じ**になり、既存の台では 1 度も見えなかった
   *   (CLAUDE.md §7「同じ値が 2 か所にある」/ 2026-08-27「前も後も通るなら守っていない」)。
   * 🔑 だから **`NOTICES` に 1 件も入っていない登記表**で帯を組み、
   *   閉じたあとに**その分が既読の席に残っている**ことを見る。
   *   ⚠ 渡っていなければ「登記表に無い id」として真っ先に捨てられる。
   */
  it('🔴 帯に渡した登記表が、既読の席を守る側にも渡る', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, NOTES);
    // 席を溢れさせる ── 溢れなければ取捨が起きず、渡し忘れても結果が同じ(空振り)
    const top = NOTES.map((n) => n.id).sort().at(-1) ?? '';
    store.markSeen(
      Array.from({ length: NOTICE_SEEN_MAX }, (_, i) => `${top}-zz${i}`),
      NOTES,
    );
    a.present();
    a.dismiss();

    const seen = new Set(store.seenIds());
    expect(store.seenIds(), '切り詰めが起きていない(台の空振り)').toHaveLength(NOTICE_SEEN_MAX);
    expect(
      NOTES.filter((n) => !seen.has(n.id)).map((n) => n.id),
      '帯に出した分が既読から落ちた ── 登記表が渡っていない',
    ).toEqual([]);
  });

  /**
   * 🔴 **押せない導線を作らない。** 残り 1 件で「次へ」を出すと、
   * 押しても何も起きない(= 無言の dead click)。
   */
  it('⚠ 残り 1 件のときは「次へ」を出さない', () => {
    const a = createAnnounce(region, new NoticeStore(memory()), NOTES);
    a.present();
    // ⚠ 空振り防止 ── 2 件のときは在ること(無ければ下は自明に通る)
    expect(
      region.querySelector('[data-pkc-action="next-announce"]'),
      '2 件あるのに「次へ」が無い',
    ).not.toBeNull();
    a.next();
    expect(
      region.querySelector('[data-pkc-action="next-announce"]'),
      '残り 1 件なのに「次へ」が出ている(押しても何も起きない)',
    ).toBeNull();
    expect(
      region.querySelector('[data-pkc-action="dismiss-announce"]'),
      '閉じる導線まで消えた',
    ).not.toBeNull();
  });

  /**
   * 🔴 **送った後も焦点が帯に残る**(CLAUDE.md §10「閉じたら焦点を返す」)。
   *
   * ⚠ 送るたびに帯を描き直す = **押したボタンごと消える**ので、何もしないと
   *   焦点が `<body>` へ落ちる ── 鍵で読み進める user は **2 件目で止まる**。
   * ⚠ 対照群を同じ it に置く(帯の外に焦点が在るなら**奪わない**)──
   *   置かないと「常に focus する」実装が通り、作業中の入力欄から焦点を盗む。
   */
  it('🔴 送っても焦点が帯に残る(鍵で読み進められる)', () => {
    const a = createAnnounce(region, new NoticeStore(memory()), NOTES);
    a.present();
    const next = region.querySelector<HTMLElement>('[data-pkc-action="next-announce"]')!;
    next.focus();
    expect(document.activeElement, '前提: 「次へ」に焦点が無い').toBe(next);
    a.next();
    expect(
      region.contains(document.activeElement),
      '送ったら焦点が帯の外へ落ちた(鍵で次が押せない)',
    ).toBe(true);

    // 🔑 対照群 ── 帯の外に焦点が在るときは奪わない
    const outside = document.createElement('input');
    document.body.append(outside);
    const a2 = createAnnounce(region, new NoticeStore(memory()), NOTES);
    a2.present();
    outside.focus();
    expect(document.activeElement, '前提: 外に焦点が無い').toBe(outside);
    a2.next();
    expect(document.activeElement, '作業中の欄から焦点を奪った').toBe(outside);
  });

  /**
   * 🔴 **残りの件数が減る。** 1 件ずつ出す以上、「あと何件あるか」は
   * 見出しの数字が**唯一の手掛かり**である。
   * ⚠ 「2 件と出る」だけでは、**数が動かない**実装(常に総数を出す)が通る。
   */
  it('🔴 見出しの残り件数が、送るたびに減る', () => {
    const head = (): string =>
      region.querySelector('[data-pkc-field="announce-title"]')?.textContent ?? '';
    const a = createAnnounce(region, new NoticeStore(memory()), NOTES);
    a.present();
    expect(head(), '残り件数が出ていない').toContain('残り 2 件');
    a.next();
    expect(head(), '残り 1 件でまだ件数を出している').not.toContain('2 件');
  });

  it('⚠ 未読が 0 件なら**行の高さを 0 に保つ**(空の枠を残さない)', () => {
    const store = new NoticeStore(memory());
    store.markSeen(NOTES.map((n) => n.id));
    createAnnounce(region, store, NOTES).present();
    expect(region.hidden, '空の枠が出ている').toBe(true);
    expect(region.textContent).toBe('');
  });

  it('🔴 閉じると既読になり、次からは出ない', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, NOTES);
    a.present();
    a.dismiss();
    expect(region.hidden).toBe(true);
    a.present();
    expect(region.hidden, '読んだお知らせが出直している').toBe(true);
  });

  /**
   * ⚠ **出した時点の未読だけを既読にする。** 表示中に登記表が増えても、
   * user が見ていない物まで既読にしない。
   */
  it('⚠ 見ていないお知らせまで既読にしない', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, [NOTES[1]!]); // 古い方だけ見せる
    a.present();
    a.dismiss();
    expect(store.seenIds()).toEqual(['2026-01-01-a']);
  });

  it('🔴 「今後は出さない」で恒久オフになり、既読にもなる', () => {
    const st = memory();
    const store = new NoticeStore(st);
    const a = createAnnounce(region, store, NOTES);
    a.present();
    a.mute();
    expect(region.hidden).toBe(true);
    // 戻したときに、もう読んだ物が出直さない
    expect(store.seenIds()).toHaveLength(2);
    expect(new NoticeStore(st).enabled(), '恒久オフが保存されていない').toBe(false);
  });

  it('恒久オフなら未読が在っても出ない', () => {
    const store = new NoticeStore(memory());
    store.setEnabled(false);
    createAnnounce(region, store, NOTES).present();
    expect(region.hidden, 'オフなのに出ている').toBe(true);
  });

  /**
   * ⚠ **設定から切っただけの user は読んでいない** ── `hide` は既読にしない。
   * 既読にすると、戻したときに「見ていないお知らせ」が消えたままになる。
   */
  it('⚠ 設定から切っても既読にはしない(戻せば出直す)', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, NOTES);
    a.present();
    a.hide();
    expect(store.seenIds(), '読んでいないのに既読にした').toEqual([]);
  });

  /**
   * 🔴 **素のテキストとして描く**(`textContent`)。
   *
   * ⚠ 1 巡目はここを「`**強調**` が `<strong>` にならない」で見ていた ──
   * **`innerHTML` で描いても markdown は HTML にならない**ので、
   * `innerHTML` へ替える変異が素通りした(変異試験で判明)。
   * 🔑 だから fixture は **HTML そのもの**にする ── 描き方の違いが出る唯一の形である。
   */
  it('🔴 素のテキストで出る(HTML として描かない)', () => {
    createAnnounce(region, new NoticeStore(memory()), [
      { id: '2026-08-08-x', title: 't', items: ['<b>太字</b>と <img src="x"> を書いた'] },
    ]).present();
    const li = region.querySelector('[data-pkc-announce] li')!;
    expect(li.children.length, 'HTML として描いている').toBe(0);
    expect(li.textContent, '原文が消えている').toContain('<b>太字</b>');
  });

  /** ⚠ **導線が画面に在る**(API を直接呼ぶ test は、ボタンが消えても通る)。 */
  it('🔴 閉じる導線と、戻せる導線が画面に在る', () => {
    createAnnounce(region, new NoticeStore(memory()), NOTES).present();
    expect(region.querySelector('[data-pkc-action="dismiss-announce"]'), '閉じる導線が無い')
      .not.toBeNull();
    expect(region.querySelector('[data-pkc-action="mute-announce"]'), '戻せる導線が無い')
      .not.toBeNull();
    // ⚠ **戻し道をその場に書く**(押した後に探させない)
    const mute = region.querySelector('[data-pkc-action="mute-announce"]')!;
    expect(mute.getAttribute('title') ?? '', '戻せることが書かれていない').toContain('システム');
  });

  /**
   * 🔴 **閉じるは、流れる箱の外に在る**(#151、2026-08-14 の実機報告)。
   *
   * ⚠ 「導線が在る」だけの上の test は、**壊れていても通っていた** ──
   * 閉じるは本文・案内文のあとに在り、面は `max-height: 30vh` で中を流すので、
   * お知らせが 2 件も在れば**箱の中で見切れて**いた(実機で「閉じ方が分からない」)。
   * 🔑 だから見るのは**在るか**ではなく**どこに在るか**である ──
   * 流れるのは `announce-body` だけなので、閉じるが**その中に居ないこと**を pin する。
   * ⚠ 実際に見えているか(高さ・重なり)は DOM では測れない ── smoke が見る
   * (`tests/smoke/help-announce.smoke.spec.ts`)。
   */
  it('🔴 閉じるは見出しの行に在り、流れる本文の中に入っていない', () => {
    createAnnounce(region, new NoticeStore(memory()), NOTES).present();
    const close = region.querySelector('[data-pkc-action="dismiss-announce"]')!;
    const head = region.querySelector('[data-pkc-field="announce-title"]')!;
    const body = region.querySelector('[data-pkc-field="announce-body"]')!;
    // ⚠ 空振り防止 ── 本文の箱そのものが在ること(無ければ下の 2 つは自明に通る)
    expect(body, '流れる本文の箱が無い').not.toBeNull();
    expect(head.contains(close), '閉じるが見出しの行に無い').toBe(true);
    expect(body.contains(close), '閉じるが流れる箱の中に在る(見切れる)').toBe(false);
    // 🔑 **順も pin する** ── 見出しを本文の後ろへ回すと、包含関係は保ったまま
    //    「見出し」が本文の下に出る(マニュアルの「見出しに在るので」が嘘になる)
    expect(
      head.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING,
      '見出しが本文より後ろに在る',
    ).toBeTruthy();
  });

  /** ⚠ 件数を出す(「何件あるか」に気づく手掛かり)。 */
  it('⚠ 2 件以上なら件数が出る', () => {
    createAnnounce(region, new NoticeStore(memory()), NOTES).present();
    expect(region.querySelector('[data-pkc-field="announce-title"]')?.textContent).toContain(
      '2 件',
    );
  });

  /**
   * 🔴 **出した分だけを既読にする。**
   * ⚠ 1 巡目の fixture は `all === shown` にしかならず、`shown` を `all` に
   *   すり替える変異が素通りした ── **上限を超える登記表**が未測定の次元だった。
   */
  it('🔴 表示上限を超えていても、出した分だけ既読にする', () => {
    const many = Array.from({ length: NOTICE_SHOW_MAX + 3 }, (_, i) => ({
      id: `2026-01-${String(i + 1).padStart(2, '0')}-x`,
      title: `t${i}`,
      items: ['本文'],
    }));
    expect(many.length, 'fixture が上限を超えていない(空振り)').toBeGreaterThan(NOTICE_SHOW_MAX);
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, many);
    a.present();
    a.dismiss();
    expect(store.seenIds(), '出していない分まで既読にした').toHaveLength(NOTICE_SHOW_MAX);
  });

  /** ⚠ 出していないなら、閉じても既読にならない(恒久オフ中の `dismiss`)。 */
  it('⚠ 出していないお知らせは、閉じても既読にならない', () => {
    const store = new NoticeStore(memory());
    store.setEnabled(false);
    const a = createAnnounce(region, store, NOTES);
    a.present(); // 恒久オフなので何も出ない
    a.dismiss();
    expect(store.seenIds(), '見ていないのに既読になった').toEqual([]);
  });
});

/**
 * 🔴 **押した先が繋がっている**(2026-08-08、変異試験の指摘)。
 *
 * ⚠ binder の 3 ハンドラは**1 度も実行されていなかった** ── 中身を空にしても、
 * 値を反転して渡しても、全 test が緑だった。`repo-hygiene` は「表に名前が在るか」
 * しか見ないので、**名前を消す変異は殺せるが、中身を空にする変異は殺せない**。
 */
describe('🔴 帯と設定のボタンが、受け手まで届く', () => {
  it('次へ / 閉じる / 今後は出さない / 設定の切替が、それぞれの受け手を呼ぶ', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const band = document.createElement('section');
    root.append(band);
    createAnnounce(band, new NoticeStore(memory()), NOTES).present();
    const settingsHost = document.createElement('div');
    root.append(settingsHost);
    new SettingsRenderer(settingsHost, undefined, undefined, new NoticeStore(memory())).render(
      initialState,
    );

    const calls: string[] = [];
    const stop = bindActions(root, { onState: () => () => {} } as unknown as Dispatcher, {
      dismissAnnounce: () => calls.push('dismiss'),
      nextAnnounce: () => calls.push('next'),
      muteAnnounce: () => calls.push('mute'),
      setNoticesEnabled: (on) => calls.push(`set:${String(on)}`),
    });

    // ⚠ 「次へ」は 2 件以上のときだけ出る ── NOTES は 2 件なので在る
    root.querySelector<HTMLElement>('[data-pkc-action="next-announce"]')!.click();
    root.querySelector<HTMLElement>('[data-pkc-action="dismiss-announce"]')!.click();
    root.querySelector<HTMLElement>('[data-pkc-action="mute-announce"]')!.click();
    const box = root.querySelector<HTMLInputElement>('[data-pkc-field="notices-enabled"]')!;
    // ⚠ **押した後の値**を渡すこと(反転して渡す変異をここで殺す)
    box.checked = false;
    box.click(); // click は checked を反転させる → true
    expect(calls, '受け手が呼ばれていない / 値が反転している').toEqual([
      'next',
      'dismiss',
      'mute',
      'set:true',
    ]);
    stop();
  });
});

/**
 * 🔴 **配線そのもの**(`main.ts` はどの test からも実行されない)。
 * ⚠ ここが無いと「設定を切っただけの user を既読にする」型の取り違えが
 *   **全 test 緑のまま**出荷される(変異試験で実際に確かめた)。
 */
describe('🔴 お知らせの配線(main.ts から取り出した分)', () => {
  it('🔴 設定から切っても既読にしない / 保存する', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, NOTES);
    a.present();
    const s = announceServices(a, store);
    s.setNoticesEnabled(false);
    expect(store.enabled(), '設定を保存していない').toBe(false);
    expect(store.seenIds(), '読んでいないのに既読にした').toEqual([]);
    expect(region.hidden, '切ったのに帯が出たまま').toBe(true);
  });

  /**
   * 🔴 **戻す側もその場で効く**(2026-08-08、レビュー指摘)。
   * ⚠ 直す前は `if (!on)` だけで、**切る側は即座に効き、戻す側は次の起動まで
   *   効かなかった**。test も `false` しか呼んでいなかったので誰も気づかない。
   */
  it('🔴 設定から戻すと、その場で帯が出直す', () => {
    const store = new NoticeStore(memory());
    store.setEnabled(false);
    const a = createAnnounce(region, store, NOTES);
    const s = announceServices(a, store);
    s.setNoticesEnabled(true);
    expect(store.enabled(), '設定を保存していない').toBe(true);
    expect(region.hidden, '戻したのに帯が出ない(次の起動まで効かない)').toBe(false);
  });

  /** ⚠ 未読が無ければ、戻しても空の枠は立たない。 */
  it('⚠ 戻しても、未読が無ければ何も出ない', () => {
    const store = new NoticeStore(memory());
    store.markSeen(NOTES.map((n) => n.id));
    store.setEnabled(false);
    const a = createAnnounce(region, store, NOTES);
    announceServices(a, store).setNoticesEnabled(true);
    expect(region.hidden, '読んだものが出直した').toBe(true);
  });

  it('🔴 閉じるは既読にする(hide にすり替わっていない)', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, NOTES);
    a.present();
    announceServices(a, store).dismissAnnounce();
    expect(store.seenIds(), '閉じても既読にならない').toHaveLength(2);
  });

  /**
   * 🔴 **「次へ」は畳まない**(#475)。⚠ `dismiss` にすり替える変異は、
   *   「既読になった」しか見ない test では殺せない ── **帯が残ること**と
   *   **残りが既読になっていないこと**を対で見る。
   */
  it('🔴 「次へ」は 1 件だけ進める(閉じるにすり替わっていない)', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, NOTES);
    a.present();
    announceServices(a, store).nextAnnounce();
    expect(region.hidden, '送っただけで帯が畳まれた').toBe(false);
    expect(store.seenIds(), '残りまで既読にした').toEqual(['2026-08-08-b']);
  });

  it('🔴 「今後は出さない」の後に、画面を映し直す', () => {
    const store = new NoticeStore(memory());
    const a = createAnnounce(region, store, NOTES);
    a.present();
    let redrawn = 0;
    announceServices(a, store, () => {
      redrawn += 1;
    }).muteAnnounce();
    expect(store.enabled(), '恒久オフになっていない').toBe(false);
    expect(redrawn, '設定画面を映し直していない(古い値が見えたままになる)').toBe(1);
  });
});

/**
 * 🔴 **自分の行に出る**(裁定 Q5)。
 * ⚠ `notices` は取込のたびに中身が作り替わる ── 相乗りすると読む前に消える。
 * ⚠ `update` と同じ行にすると、両方出たときに重なる。
 */
describe('🔴 帯の置き場', () => {
  it('notices / update とは別の器である', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const regions = buildShell(root);
    expect(regions.announce, 'お知らせの器が無い').toBeTruthy();
    expect(regions.announce).not.toBe(regions.notices);
    expect(regions.announce).not.toBe(regions.update);
    expect(regions.announce.getAttribute('data-pkc-region')).toBe('announce');
    expect(regions.announce.hidden, '既定で場所を取っている').toBe(true);
    /**
     * ⚠ **画面に入っている**ことまで見る(2026-08-08、変異試験の指摘)──
     * 属性だけ見ていたので、`shell.append` から外す変異が素通りした
     * (器は返るが、どこにも表示されない)。
     */
    expect(regions.announce.parentElement, '帯が shell に入っていない').toBe(
      root.querySelector('[data-pkc-region="shell"]'),
    );
  });

  /**
   * 🔴 **grid の区画名が 3 つとも別**。同じ area に載せると重なる ──
   * `shell.ts` を直しても CSS を直し忘れると、そこで初めて重なる。
   */
  it('🔴 CSS の区画が notices / update と別に取ってある', async () => {
    const css = await import('node:fs').then((fs) =>
      fs.readFileSync('src/styles/app.css', 'utf-8'),
    );
    expect(css, 'announce の区画が無い').toMatch(/\[data-pkc-region='announce'\]\s*\{[^}]*grid-area:\s*announce/);
    /**
     * 🔴 **版面は 9 つある** ── 広い / 1100px 以下 / 720px 以下の 3 つに加えて、
     * #197(ペインを畳む)で 左だけ / 右だけ / 両方畳んだ の 3 つ、さらに
     * **#607(2026-08-30)で狭い 2 帯にも畳んだ版面**が 3 つ増えた
     * (1100px 以下に 2 つ / 720px 以下に 1 つ ── 720px は 3 通りを 1 規則にまとめた)。
     *
     * ⚠ #607 は「**数だけ書き換えると検査ごと骨抜きになる**」と警告していたが、
     *   下の `for (const areas of layouts)` が**版面ごとに全幅の帯を見る**ので、
     *   増えた 3 つも自動的に検められる ── 骨抜きにはならない。
     * 🔑 それでも数を pin し続けるのは、**版面を足した人がここで必ず気づく**ためである。
     * ⚠ 1 巡目は `exec` で**最初の 1 つしか読んでおらず**、狭い 2 つの版面から
     *   帯の行を消す変異が素通りした(変異試験で判明)。
     * ⚠ **数を実数で pin する** ── 版面を足した人がここで必ず気づく
     *   (畳んだ版面から帯の行を落とすと、user は保存エラーを見られなくなる)。
     */
    /**
     * ⚠ **注釈を先に落とす**(2026-08-29)。ここは「行が**在る**」ことの主張なので、
     *   CLAUDE.md §1 の作法どおり**コメントは検査を満たしてしまう** ──
     *   区画の行を消しても、同じ名前を書いた注釈が残っていれば 1 行と数えられ、
     *   **緑のまま帯が版面から落ちる**。
     * ⚠ 剥ぐのは **`stripComments`**(`css-blocks.ts`)── CSS の正本はこちらである。
     *   `codeOnly` は JS/TS 用で、`url(//cdn/x.png)` のような `:` の付かない `//` を
     *   **行末まで削る**(`code-only.ts` の docstring がそう戒めている)。
     */
    const layouts = [...stripComments(css).matchAll(/grid-template-areas:\s*([^;]+);/g)].map(
      (m) => m[1] ?? '',
    );
    /**
     * ⚠ **2026-09-02 に 9 → 8**(#632 段①)── `@media (max-width: 720px)` の
     *   版面 2 つ(素の 1 列 / 畳んだ 1 列)が消え、スマホ用画面の 1 つが増えた。
     *   スマホでは畳みを画面へ写さない(`applyPaneVisibility` のガード)ので、
     *   「畳んだときの 1 列」という版面がそもそも要らなくなった。
     */
    expect(layouts, '版面を全部読めていない(空振り)').toHaveLength(8);
    /**
     * 🔑 **名前は手で並べず、いちばん広い版面から引く** ── 1 行を丸ごと
     *   占めている区画(全部のセルが同じ名前)が「全幅の帯」である。
     * ⚠ 手で並べると、帯を足した人がここを広げ忘れる(実際 #413 で 3 本ぶん忘れた)。
     * ⚠ 数は**実数で pin する** ── 引き方が壊れて 0 件になったら気づけない。
     */
    const rowsOf = (areas: string): string[][] =>
      areas
        .split('\n')
        .map((l) => l.trim().replace(/^'|'$/g, '').split(/\s+/).filter(Boolean))
        .filter((cells) => cells.length > 0);
    const FULL_WIDTH_AREAS = rowsOf(layouts[0] ?? '')
      .filter((cells) => cells.length > 1 && cells.every((c) => c === cells[0]))
      .map((cells) => cells[0]!);
    expect(
      FULL_WIDTH_AREAS,
      '全幅の帯を引けていない(空振り)。帯を増減したらこの数も直す',
    ).toEqual(['capture', 'timers', 'alarms', 'announce', 'update', 'draft', 'notices']);
    /**
     * 🔴 **宣言した名前が、どれも基準の版面に出ていること**(2026-08-29 の着地前レビュー)。
     *
     * ⚠ 上の `FULL_WIDTH_AREAS` は**基準の版面から**引くので、
     *   「**基準にも書き忘れた**」型の事故(= #413 の一段深い形)には鳴らない。
     * 🔑 だから**宣言の側**(`grid-area: x`)と突き合わせる ── 除外リストを
     *   持たずに済む形にしてある(手で並べた瞬間、また広げ忘れる)。
     */
    const declared = new Set(
      [...stripComments(css).matchAll(/grid-area:\s*([a-z-]+)\s*;/g)].map((m) => m[1]!),
    );
    const inBase = new Set(rowsOf(layouts[0] ?? '').flat());
    expect(declared.size, '`grid-area:` を引けていない(空振り)').toBeGreaterThan(7);
    expect(
      [...declared].filter((n) => !inBase.has(n)).sort(),
      '`grid-area:` で宣言したのに、基準の版面に置いていない区画がある(暗黙のトラックへ落ちる)',
    ).toEqual([]);
    /**
     * 🔴 **伸びるのは本文の行だけ**(2026-08-29 の着地前レビュー、変異 M3)。
     *
     * ⚠ 上のセル検査は「どの行がどの区画か」しか見ないので、**行の並びを
     *   入れ替える**変異が生き延びた ── `grid-template-rows` の `1fr` が
     *   `detail` ではなく `capture` に当たると、**狭い窓で本文が中身の高さまで縮み**、
     *   帯だけが伸びる。⚠ **区画の名前は 1 つも変わらない**ので、名前を見る検査は全部緑。
     * 🔑 **`1fr` の位置と、`detail` を含む行の位置が一致すること**を見る。
     * ⚠ `grid-template-rows` を書いていない版面は継承なので対象外 ── ただし
     *   「1 つも見つからない」= 引き方が壊れた、なので**数を実数で pin する**。
     */
    const withRows = [
      ...stripComments(css).matchAll(
        /grid-template-areas:\s*([^;]+);\s*grid-template-rows:\s*([^;]+);/g,
      ),
    ];
    expect(withRows.length, '行の丈を宣言している版面を引けていない(空振り)').toBe(2);
    /**
     * ⚠ **括弧の中で切らない**(2026-09-02)── `minmax(0, 1fr)` は空白を含むので、
     *   素の `split(/\s+/)` では **1 本の丈が 2 本に割れて**「丈の数と行数が合わない」で
     *   落ちる。🔑 スマホ用画面は素の `1fr` ではなく `minmax(0, 1fr)` を使う
     *   (素の `1fr` = `minmax(auto, 1fr)` なので、**重ねた 3 面のうち背の高い面の
     *   min-content が行を押し広げ**、本文が画面の外へ出る)。
     */
    const tracksOf = (v: string): string[] => {
      const out: string[] = [];
      let depth = 0;
      let cur = '';
      for (const ch of v.trim()) {
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        if (depth === 0 && /\s/.test(ch)) {
          if (cur !== '') out.push(cur);
          cur = '';
        } else cur += ch;
      }
      if (cur !== '') out.push(cur);
      return out;
    };
    for (const m of withRows) {
      const rows = rowsOf(m[1] ?? '');
      const tracks = tracksOf(m[2] ?? '');
      expect(tracks.length, '丈の数と区画の行数が合っていない').toBe(rows.length);
      // ⚠ 伸びる丈は **1 本だけ**(2 本あると「どちらが本文か」が読めない)
      expect(
        tracks.filter((t) => t.includes('1fr')).length,
        '伸びる行が 1 本ではない',
      ).toBe(1);
      expect(
        tracks.findIndex((t) => t.includes('1fr')),
        '伸びる行が本文(detail)ではない ── 狭い窓で本文が縮み、帯だけが伸びる',
      ).toBe(rows.findIndex((cells) => cells.includes('detail')));
    }
    for (const areas of layouts) {
      /**
       * 🔴 **全幅の帯は 7 本ある**(2026-08-29 に 3 → 7 へ広げた)。
       *
       * ⚠ 直す前は `announce` / `update` / `notices` の **3 つしか見ておらず**、
       *   #413 で足した **`capture` / `timers` / `alarms` が誰にも守られていなかった** ──
       *   実際に 1100px 以下と 720px 以下の版面から 3 行とも落ちており、
       *   帯は暗黙の列へ化けて**互いに重なり、480px では画面の外**に出ていた
       *   (`app.css:287` の「止める口が消えると、マイクが回り続ける」が破れていた)。
       * 🔑 **`grid-area:` を宣言している名前を数え上げて、その全部を見る**
       *   ── 名前を手で並べると、次に足した人がまたここを広げ忘れる。
       */
      /**
       * 🔴 **「行が在る」ではなく「行を丸ごと占めている」まで見る**
       *   (2026-08-29 の着地前レビューが 3 つの変異で突いた)。
       *
       * ⚠ 直す前は `l.includes(name)` で**セルを 1 つも読んでいなかった**ので、
       *   次がどれも**緑のまま**通った:
       *   ① `'capture capture xx'` → 収録の帯が**画面幅の 2/3** になる
       *   ② `'alarms gripl gripl'` → 非矩形になり**版面が丸ごと無効**になる
       *   ③ 行の**並び**を入れ替える → `1fr` が本文以外に当たる(下の別 assert で見る)
       * 🔑 セル数と中身の両方を等値で見る ── 「その名前だけが、器の端から端まで」。
       */
      const grid = rowsOf(areas);
      const cols = grid[0]?.length ?? 0;
      expect(cols, `版面のセルを読めていない(空振り)`).toBeGreaterThan(0);
      for (const name of FULL_WIDTH_AREAS) {
        const rows = grid.filter((cells) => cells.includes(name));
        expect(rows, `${name} の行が 1 つではない版面がある`).toHaveLength(1);
        expect(
          rows[0],
          `${name} が全幅を占めていない版面がある(帯が器の一部にしか出ない)`,
        ).toEqual(Array.from({ length: cols }, () => name));
      }
    }
  });

  /**
   * 🔴 **お知らせと注意は同じ形**(#151。「同じものは同じ場所に在る」)。
   *
   * どちらも `max-height: 30vh` の帯で、中身が溢れうる。**流れてよいのは
   * 読むものだけ**で、閉じる導線を流してはいけない ── お知らせ側で実機報告された
   * 欠陥(閉じるが箱の中で見切れる)の同型が、注意側にも在った。
   *
   * ⚠ **実ブラウザで見ているのはお知らせ側だけ**である(注意の帯を溢れさせるには
   * 200 件級の取込が要る)。ここは**構造が揃っていること**を静的に pin する ──
   * 片方だけ直す変更をこの test が落とす。
   * ⚠ コメントを剥いでから読む(注記の中の字面に当てない)。
   */
  it('🔴 お知らせと注意は同じ形 ── 流れるのは中身だけで、見出しは固定', async () => {
    const raw = await import('node:fs').then((fs) =>
      fs.readFileSync('src/styles/app.css', 'utf-8'),
    );
    /**
     * ⚠ **`@media` の中まで拾わない**(レビュー 2026-08-14)。
     * 「どれかに在ればよい」という主張なので、印刷や狭い版面だけの規則で
     * **画面の規則を消しても緑**になりうる。この file は「`@media` は最後に置く」
     * 規約なので、最初の `@media` で切る ── ⚠ 規約が破れたら**落ちる**側に倒れる。
     */
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, '');
    const at = stripped.indexOf('@media');
    expect(at, '@media が 1 つも無い(規約が変わった可能性)').toBeGreaterThan(0);
    const css = stripped.slice(0, at);
    /**
     * ⚠ **同じ selector の規則は 1 つとは限らない。** 1 稿目は
     * `indexOf` で最初の 1 つだけ読み、**版面の `grid-area` の規則**に当たって
     * 落ちた ── 隣の test が戒めているのと同じ罠を、同じ file で踏んだ。
     * ⚠ 2 稿目は `"${sel} {"` で探したので、**選択子リスト**
     * (`A,\nB {`)に書いた規則を 1 つも拾えなかった(空振りで落ちて判明)。
     * 🔑 **構文で拾う** ── `選択子 { 宣言 }` を全部読み、選択子リストを
     * `,` で割って**丸ごと一致**を見る。部分一致より厳密である
     * (`A > button` を A の規則と読み違えない)。
     */
    const block = (selector: string): string => {
      const found: string[] = [];
      const re = /([^{}]+)\{([^{}]*)\}/g;
      for (let m = re.exec(css); m; m = re.exec(css)) {
        const sels = (m[1] ?? '').split(',').map((x) => x.trim());
        if (sels.includes(selector)) found.push(m[2] ?? '');
      }
      expect(found.length, `${selector} の規則が無い(空振り)`).toBeGreaterThan(0);
      return found.join('\n');
    };

    for (const region of ["[data-pkc-region='announce']", "[data-pkc-region='notices']"]) {
      /**
       * ⚠ **`flex-direction` だけでは足りない**(レビュー 2026-08-14、実際に
       * 変異を当てて生存を確認された)。`display: flex` を消すと
       * `flex-direction` は無効になり、中身が縮まなくなって**帯ごと流れる**
       * = #151 で直した欠陥が戻る。宣言を名指しで全部見る。
       */
      expect(block(region), `${region} が flex になっていない`).toMatch(/display:\s*flex/);
      expect(block(region), `${region} が縦並びの箱になっていない`).toMatch(
        /flex-direction:\s*column/,
      );
      // ⚠ 高さを切っていないと、そもそも溢れず本文の 1fr を食う(P8 段㉒)
      expect(block(region), `${region} の高さが青天井`).toMatch(/max-height:\s*30vh/);
      // ⚠ 逃げ場(低い画面で中身がこぼれない)
      expect(block(region), `${region} に逃げ場が無い`).toMatch(/overflow:\s*auto/);
    }
    /**
     * 🔑 **見出しの行が flex でなければ、右端へ寄せる規則は 1 行も効かない**
     * (`margin-inline-start: auto` は inline-level では 0 に解決される)。
     * ⚠ 字面と貼り付きも、寄せ直すときに落としやすい ── 実際 1 稿目で
     * `font-weight` を落とし、見出しが中の見出しより細くなっていた。
     */
    for (const head of [
      "[data-pkc-field='announce-title']",
      "[data-pkc-field='notices-title']",
    ]) {
      expect(block(head), `${head} が flex の行になっていない`).toMatch(/display:\s*flex/);
      expect(block(head), `${head} の見出しが太字でない`).toMatch(/font-weight:\s*600/);
      expect(block(head), `${head} が送っても残らない`).toMatch(/position:\s*sticky/);
    }
    // 🔑 **流れるのは中身のほう** ── これが無いと帯ごと流れて見出しが消える
    for (const scroller of ["[data-pkc-field='announce-body']", "[data-pkc-region='notices'] ul"]) {
      expect(block(scroller), `${scroller} が流れない`).toMatch(/overflow:\s*auto/);
    }
    // 🔑 **閉じるは右端**(お知らせの文面とマニュアルがそう書いている)
    expect(css, '閉じるを右端へ寄せる規則が無い').toMatch(
      /\[data-pkc-field='notices-title'\]\s*>\s*button\s*\{[^}]*margin-inline-start:\s*auto/,
    );
  });
});

describe('🔴 「今後は出さない」の戻し道(設定の「表示」)', () => {
  it('設定に切替が在り、いまの値が映る', () => {
    const store = new NoticeStore(memory());
    const host = document.createElement('div');
    document.body.append(host);
    new SettingsRenderer(host, undefined, undefined, store).render(initialState);
    const box = host.querySelector<HTMLInputElement>('[data-pkc-field="notices-enabled"]');
    expect(box, '戻し道が無い(押した user が復帰できない)').not.toBeNull();
    expect(box!.checked, '既定は出す').toBe(true);
    // ⚠ 読める場所をその場に書く(「消えた」と思わせない)
    // 🔴 #1017 段③-2:一覧はこの下(「これまでのお知らせ」)に在る(ヘルプではない)
    expect(host.textContent, '読める場所が書かれていない').toContain('これまでのお知らせ');
  });

  /**
   * 🔴 **既定の store は帯と同じ 1 個**(2026-08-08、変異試験の指摘)。
   * ⚠ test が store を**手で渡していた**ので、既定引数を別物にする変異が
   *   素通りした ── 実アプリが通るのは既定引数の側である。
   */
  it('🔴 設定の既定の store が、アプリ共有の 1 個である', () => {
    const host = document.createElement('div');
    document.body.append(host);
    appNoticeStore.setEnabled(false);
    try {
      new SettingsRenderer(host).render(initialState); // 既定引数の経路
      expect(
        host.querySelector<HTMLInputElement>('[data-pkc-field="notices-enabled"]')!.checked,
        '設定が帯と別の store を見ている',
      ).toBe(false);
    } finally {
      appNoticeStore.setEnabled(true);
    }
  });

  /**
   * 🔴 **帯から切ったことが、設定画面に映る。**
   * ⚠ 器は 1 度しか組まないので、映さないと**古い値が見える** ── そして user は
   *   「切ったのに戻っている」と読む(CLAUDE.md「設定画面の値の同期」)。
   */
  it('🔴 帯から切った後に設定を開き直すと、オフが映る', () => {
    const store = new NoticeStore(memory());
    const host = document.createElement('div');
    document.body.append(host);
    const s = new SettingsRenderer(host, undefined, undefined, store);
    s.render(initialState); // 1 度目 = 器を組む
    createAnnounce(region, store, NOTES).mute(); // 画面の外で設定が変わる
    s.render(initialState); // 2 度目 = 器は組み直さない
    const box = host.querySelector<HTMLInputElement>('[data-pkc-field="notices-enabled"]')!;
    expect(box.checked, '古い値のまま見えている').toBe(false);
  });
});

/**
 * 🔴 **配ったお知らせの文面は、あとから書き換えても届かない**(#220-7)。
 *
 * 既読は **id の集合**である(`unreadNotices`)。だから既に配った entry の文面を
 * その場で直しても、**その id を閉じた user はもう見ない** ── #219 で実際にやった
 * (2026-08-16 の entry の 1 行を書き換えた)。id を振り直すのも禁じ手
 * (`.claude/skills/notice-writing/SKILL.md`「id は既読の鍵」)。
 *
 * 🔑 だから **文面を等値 pin** して、書き換えたら**必ず落ちる**ようにする。
 * 落ちたときの選択肢は 2 つしかない:
 *   ① 挙動が変わったなら **新しい entry を足す**(既読の user にも帯で届く)
 *   ② 誤字直し等で届かなくてよいなら、**この表を更新する**(= 届かないと認める)
 * ⚠ どちらも「気づかずに書き換える」ことだけを防ぐ形である。
 */
describe('お知らせの文面は固定(#220-7)', () => {
  /** id → 文面(題名 + items)の digest。⚠ **足したら 1 行足す**。 */
  /**
   * 🔴 **3 つ目の欄は「もう配ったか」**(2026-09-08、user 報告への修理で足した)。
   *
   * ⚠ 直す前この表は digest しか持たず、落ちたときの文言は「配った id を書き換えた」でも
   *   「まだ配っていない id を直した」でも**同じ 1 行**だった ── だから 3 回続けて
   *   「この表を直す」を選べてしまい、**帯に出ないお知らせ**を 3 件作った。
   * 🔑 判定は `git log --oneline origin/main -S"<id>" -- src/features/notice/notice-log.ts` ──
   *   `/dev/` は main HEAD を配るので、**main に入った = 配った**である
   *   (⚠ `git show v3.2.0:…` は**本番の tag** にしか答えない。それで 3 回外した)。
   * ⚠ 印を付ける作業そのものが「main で確かめる」を強制する ── だから欄で持つ。
   */
  /**
   * 🔴 **3 つ目の「配布済みの印」は外した**(2026-09-15、#930)。
   *
   * ## 何が起きていたか
   *
   * 印は entry を足した人が**手で**付けるもので、足した時点では正しい(まだ配っていない)。
   * ⚠ ところが **merge した瞬間に配布済みへ変わる**のに、誰も戻ってきて付け直さない ──
   *   実測(2026-09-15):登記表の **30 件は全部 `origin/main` に在る**のに、
   *   印が付いていたのは **3 件**だけだった。
   *
   * 🔴 **腐る向きが危ない側である。** 残り 27 件について、計器は
   *   「**まだ配っていないので直してよい**」と**嘘を言う** ── その言葉に従って文面を直すと、
   *   **既読の user には 1 文字も届かないまま**、これから読む人にだけ違う字が出る。
   * ⚠ しかも嘘は「対策済み」の顔で残る(欄が在り、意味も書いてあるので、
   *   **印が無いことを「配っていない証拠」と読む**)。
   *
   * ## だからどうしたか ── **言い分けをやめた**
   *
   * 🔑 **この計器は「配ったかどうか」を知らない。** 知らない物を知っている顔で言うから
   *   腐った ── だから**言わないことにした**。落ちたときの字は 1 つだけで、
   *   **確かめる 1 行**をその場に印字する(`git log … -S"<id>"`)。
   * ⚠ **壊れた計器は、無い計器より悪い**(CLAUDE.md §4)── 1 行打つ手間は、
   *   嘘を配る代わりに払ってよい代金である。
   *
   * ⚠ **`git` から自動で引く案は採らなかった**:PR の checkout は既定で浅く
   *   (`ci.yml` の verify は `fetch-depth` を指定していない)、`-S` の履歴探索が
   *   そこでは効かない ── 深くすると毎 PR が遅くなる(CLAUDE.md「CI を長くしない」)。
   *   🔑 これが分かったら覆る:**浅い checkout のままで配布済みを引ける手が見つかったとき**。
   */
  /**
   * ⚠ **2026-10-06(言葉の総直し)に、配布済みの文面を書き換えた**(786cb581 と比べて文面が変わった既存お知らせ 38 件の digest を取り直した。ほかに 2026-10-06-terms-cleanup を新規に足した)。
   *   「配ったお知らせは書き換えない」約束より、user の明示の指示(「全部きれいに直して」)を優先した ──
   *   画面・マニュアルの言葉と、お知らせの言葉が食い違わないようにするため。
   *   意味は変えていない(言葉の置き換えだけ)ので、既読の user に再び見せる必要は無い。
   * ⚠ **2026-11-24(画面の言葉の統一、#1982)に `2026-11-23-message-popover` の 1 項目を書き換えた**(「画面の左下」→「本文の右下」。
   *   user の明示の指示で、知らせの置き場所の言い方を実物にそろえた。元の字は git の履歴)。digest は `cd62a006` → `4dddd201`。
   */
  const KNOWN: readonly [id: string, digest: string][] = [
    /** ⚠ **#2442 で足した**(2027-01-01)。枠が満杯だったので、いちばん古い 1 件(`2026-12-26-refused-undo-notices`)を落とした ── 原本は `CHANGELOG.md`(2026-12-26 の節)。 */
    ['2027-01-01-same-title-diverge', '307e4da0'],
    /** ⚠ **#2437 で足した**(2026-12-29)。枠が満杯だったので、いちばん古い 1 件(`2026-12-26-move-refused-toast`)を落とした ── 原本は `CHANGELOG.md`(2026-12-26 の節)。 */
    ['2026-12-29-complete-cut-wording', 'c887a2e6'],
    /** ⚠ **#2429 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-visible-latest`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-inline-complete-box', '0d943d05'],
    /** ⚠ **#2426 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-chart-bind-landing`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-inline-complete-reveal-follow', '6f80f631'],
    /** ⚠ **#2423 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-refusal-tail`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-inline-complete-stack-and-cut', '8423af7c'],
    /** ⚠ **#2421 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-collection-count-smart`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-same-title-link-hint-where', '9df181f4'],
    /** ⚠ **#2416 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-keep-mark-next`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-same-title-pick-and-link-count', '9f5479fd'],
    /** ⚠ **#2413 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-append-discard-rekeep`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-same-title-link-notices', '0d49cc90'],
    /** ⚠ **#2410 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-append-mark-follow`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-rename-links-state-and-f2', 'ad9c1879'],
    /** ⚠ **#2406 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-draft-not-kept-mark`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-rename-links-and-sync-title', 'd9f2a0ce'],
    /** ⚠ **#2403 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-draft-not-kept-caution`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-full-title-and-pin-first', 'c056eb18'],
    /** ⚠ **#2401 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-place-watch-open`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-rename-detail-title', 'aaefbab6'],
    /** ⚠ **#2399 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-draft-not-kept-row`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-kept-actions-side-by-side', '95b26808'],
    /** ⚠ **#2397 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-draft-not-kept`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-kept-undo-schedule-dual', 'e3e15632'],
    /** ⚠ **#2395 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-place-note-watch`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-first-contact-trash-titles', '4333f2c3'],
    /** ⚠ **#2389 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-current-line-fast`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-sync-hand-only', '0520c3ac'],
    /** ⚠ **#2388 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-place-save-wait`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-kept-undo', '08155783'],
    /** ⚠ **#2383 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-place-note-stale`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-first-contact-counts', '3119faea'],
    /** ⚠ **#2382 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-dup-heading-open`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-refused-rollback', '3296673b'],
    /** ⚠ **#2380 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-error-repeat-edit`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-pane-fold-restore', '6c11729c'],
    /** ⚠ **#2378 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-place-inline-dirty`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-sync-version-marks', 'f3cb9c3f'],
    /** ⚠ **#2376 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-move-refused`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-sync-deleted-after-edit', 'dd5a3a75'],
    /** ⚠ **#2374 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-trash-cycle-reason`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-sync-undo-keeps-source', '4d33c136'],
    /** ⚠ **#2371 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-draft-own-place`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-sync-nest-swap', '9f0a4303'],
    /** ⚠ **#2370 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-error-repeat`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-review-trash-line', '1329d99f'],
    /** ⚠ **#2367 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-place-inline-keep`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-append-slip', '2ff6200b'],
    /** ⚠ **#2365 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-dup-heading-section`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-phone-append-tap', '08249d33'],
    /** ⚠ **#2363 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-code-draft-identity`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-sync-restore-stays', 'd5ca5e33'],
    /** ⚠ **#2361 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-25-row-draft-frontmatter`)を落とした ── 原本は `CHANGELOG.md`(2026-12-25 の節)。 */
    ['2026-12-28-batch-backup-import', '70d79d07'],
    /** ⚠ **#2359 で足した**(2026-12-28)。枠が満杯だったので、いちばん古い 1 件(`2026-12-23-mdzip-import-counts`)を落とした ── 原本は `CHANGELOG.md`(2026-12-23 の節)。 */
    ['2026-12-28-sync-plain-rollback', 'b72956aa'],
    /** ⚠ **#2357 で足した**(2026-12-27)。枠が満杯だったので、いちばん古い 1 件(`2026-12-23-drop-pptx-mdzip`)を落とした ── 原本は `CHANGELOG.md`(2026-12-23 の節)。 */
    ['2026-12-27-sync-move-only', '51f3a278'],
    /** ⚠ **#2355 で足した**(2026-12-27)。枠が満杯だったので、いちばん古い 1 件(`2026-12-23-md-export-heading-links`)を落とした ── 原本は `CHANGELOG.md`(2026-12-23 の節)。 */
    ['2026-12-27-sync-copy-only', '1cf49f9f'],
    /** ⚠ **#2353 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-22-zip-heading-links`)を落とした ── 原本は `CHANGELOG.md`(2026-12-22 の節)。 */
    ['2026-12-26-refused-titles-same-head', '42845d1b'],
    /** ⚠ **#2351 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-22-zip-sjis-note`)を落とした ── 原本は `CHANGELOG.md`(2026-12-22 の節)。 */
    ['2026-12-26-refused-titles', '834081c3'],
    /** ⚠ **#2349 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-22-zip-keep-dates`)を落とした ── 原本は `CHANGELOG.md`(2026-12-22 の節)。 */
    ['2026-12-26-workspace-open-after-writes', '41bd3cf4'],
    /** ⚠ **#2347 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-22-zip-empty-folders`)を落とした ── 原本は `CHANGELOG.md`(2026-12-22 の節)。 */
    ['2026-12-26-workspace-live-count', 'e1d7de72'],
    /** ⚠ **#2345 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-22-md-export-folders`)を落とした ── 原本は `CHANGELOG.md`(2026-12-22 の節)。 */
    ['2026-12-26-workspace-refresh', 'dd75cbd8'],
    /** ⚠ **#2344 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-sync-nofolder`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-tied-order', 'ab4b4c47'],
    /** ⚠ **#2340 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-filter-snippet`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-sync-first-round', '67631f45'],
    /** ⚠ **#2339 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-empty-guide`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-kind-counts', 'e5e78ec7'],
    /** ⚠ **#2336 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-notices-fold`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-trash-folders', '2a9d519c'],
    /** ⚠ **#2335 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-import-hint`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-reorder-batch', '30baef7a'],
    /** ⚠ **#2333 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-tip-after-click`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-late-superseded', 'e1e4b002'],
    /** ⚠ **#2331 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-page-setup-fold`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-late-rows', 'e04fc686'],
    /** ⚠ **#2329 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-boot-recovery-per-build`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-move-chain', 'ba397f63'],
    /** ⚠ **#2326 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-import-md-zip-result`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-late-reply', '4f64bae4'],
    /** ⚠ **#2325 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-import-md-zip`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-partial-refusal-undo', 'be81e2bd'],
    /** ⚠ **#2323 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-mermaid-export-size`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-move-refused-title', '4486798e'],
    /** ⚠ **#2319 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-17-prose-left`)を落とした ── 原本は `CHANGELOG.md`(2026-12-17 の節)。 */
    ['2026-12-26-refused-body-notices', '8fba7ea7'],
    /** ⚠ **#2319 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-14-duckdb-forecast-reload`)を落とした ── 原本は `CHANGELOG.md`(2026-12-14 の節)。 */
    ['2026-12-26-refused-plain-notices', 'b42a450b'],
    /** ⚠ **#2319 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-14-chart-left-label`)を落とした ── 原本は `CHANGELOG.md`(2026-12-14 の節)。 */
    /** ⚠ **#2317 で足した**(2026-12-26)。枠が満杯だったので、いちばん古い 1 件(`2026-12-07-chart-frames-hint`)を落とした ── 原本は `CHANGELOG.md`(2026-12-07 の節)。 */
    /** ⚠ **#2315 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-07-gpu-chart-axis-legend`)を落とした ── 原本は `CHANGELOG.md`(2026-12-07 の節)。 */
    /** ⚠ **#2313 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-07-append-season`)を落とした ── 原本は `CHANGELOG.md`(2026-12-07 の節)。 */
    /** ⚠ **#2309 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-06-append-composer`)を落とした ── 原本は `CHANGELOG.md`(2026-12-06 の節)。 */
    /** ⚠ **#2308 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-06-std-bars-one-row`)を落とした ── 原本は `CHANGELOG.md`(2026-12-06 の節)。 */
    /** ⚠ **#2307 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-05-edit-bar-one-row`)を落とした ── 原本は `CHANGELOG.md`(2026-12-05 の節)。 */
    /** ⚠ **#2304 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-05-figure-swap-no-jump`)を落とした ── 原本は `CHANGELOG.md`(2026-12-05 の節)。 */
    /** ⚠ **#2303 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-05-read-bar-one-row`)を落とした ── 原本は `CHANGELOG.md`(2026-12-05 の節)。 */
    /** ⚠ **#2301 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-05-edit-all-wait`)を落とした ── 原本は `CHANGELOG.md`(2026-12-05 の節)。 */
    /** ⚠ **#2297 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-04-dataflow-forecast`)を落とした ── 原本は `CHANGELOG.md`(2026-12-04 の節)。 */
    /** ⚠ **#2294 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-04-widget-export-permissions`)を落とした ── 原本は `CHANGELOG.md`(2026-12-04 の節)。 */
    /** ⚠ **#2292 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-04-task-set`)を落とした ── 原本は `CHANGELOG.md`(2026-12-04 の節)。 */
    /** ⚠ **#2289 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-04-task-schedule`)を落とした ── 原本は `CHANGELOG.md`(2026-12-04 の節)。 */
    /** ⚠ **#2287 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-04-carry-over-origin`)を落とした ── 原本は `CHANGELOG.md`(2026-12-04 の節)。 */
    /** ⚠ **#2267 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-04-sync-ai-channel`)を落とした ── 原本は `CHANGELOG.md`(2026-12-04 の節)。 */
    /** ⚠ **#2284 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-04-sync-indicator`)を落とした ── 原本は `CHANGELOG.md`(2026-12-04 の節)。 */
    /** ⚠ **#2281 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-03-announce-bar-and-hints`)を落とした ── 原本は `CHANGELOG.md`(2026-12-03 の節)。 */
    /** ⚠ **#2255 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-03-chart-popout-edit-fixes`)を落とした ── 原本は `CHANGELOG.md`(2026-12-03 の節)。 */
    /** ⚠ **#2259 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-03-sync-shared-assets`)を落とした ── 原本は `CHANGELOG.md`(2026-12-03 の節)。 */
    /** ⚠ **#2274 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-03-sync-asset-limit`)を落とした ── 原本は `CHANGELOG.md`(2026-12-03 の節)。 */
    /** ⚠ **#2260 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-02-sync-visibility`)を落とした ── 原本は `CHANGELOG.md`(2026-12-02 の節)。 */
    /** ⚠ **#2264 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-02-sync-ai-peer`)を落とした ── 原本は `CHANGELOG.md`(2026-12-02 の節)。 */
    /** ⚠ **#2262 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-02-sync-webdav`)を落とした ── 原本は `CHANGELOG.md`(2026-12-02 の節)。 */
    /** ⚠ **#2259 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-01-webmcp-setting`)を落とした ── 原本は `CHANGELOG.md`(2026-12-01 の節)。 */
    /** ⚠ **#2256 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-01-sync-iphone-handoff`)を落とした ── 原本は `CHANGELOG.md`(2026-12-01 の節)。 */
    /** ⚠ **#2255 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-01-iphone-pwa-top-clear`)を落とした ── 原本は `CHANGELOG.md`(2026-12-01 の節)。 */
    /** ⚠ **#2253 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-01-iphone-top-blur`)を落とした ── 原本は `CHANGELOG.md`(2026-12-01 の節)。 */
    /** ⚠ **#2252 で足した**(2026-12-25)。枠が満杯だったので、いちばん古い 1 件(`2026-12-01-lineage-image-finish`)を落とした ── 原本は `CHANGELOG.md`(2026-12-01 の節)。 */
    /** ⚠ **#2245 で足した**(2026-12-23)。枠が満杯だったので、いちばん古い 1 件(`2026-12-01-edit-fixes`)を落とした ── 原本は `CHANGELOG.md`(2026-12-01 の節)。 */
    /** ⚠ **#2244 で足した**(2026-12-23)。枠が満杯だったので、いちばん古い 1 件(`2026-11-30-iphone-safe-area`)を落とした ── 原本は `CHANGELOG.md`(2026-11-30 の節)。 */
    /** ⚠ **#2243 で足した**(2026-12-23)。枠が満杯だったので、いちばん古い 1 件(`2026-11-30-dataflow-lineage`)を落とした ── 原本は `CHANGELOG.md`(2026-11-30 の節)。 */
    /** ⚠ **#2228 で足した**(2026-12-22)。枠が満杯だったので、いちばん古い 1 件(`2026-11-30-note-image`)を落とした ── 原本は `CHANGELOG.md`(2026-11-30 の節)。 */
    /** ⚠ **#2227 で足した**(2026-12-22)。枠が満杯だったので、いちばん古い 1 件(`2026-11-30-table-to-chart`)を落とした ── 原本は `CHANGELOG.md`(2026-11-30 の節)。 */
    /** ⚠ **#2226 で足した**(2026-12-22)。枠が満杯だったので、いちばん古い 1 件(`2026-11-30-pdf-smart-fixes`)を落とした ── 原本は `CHANGELOG.md`(2026-11-30 の節)。 */
    /** ⚠ **#2229 で足した**(2026-12-22)。枠が満杯だったので、いちばん古い 1 件(`2026-11-29-field-check-fixes`)を落とした ── 原本は `CHANGELOG.md`(2026-11-29 の節)。 */
    /** ⚠ **#2225 で足した**(2026-12-22)。枠が満杯だったので、いちばん古い 1 件(`2026-11-29-flags-layout-polish`)を落とした ── 原本は `CHANGELOG.md`(2026-11-29 の節)。 */
    /** ⚠ **#2066 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-29-dataflow-duckdb`)を落とした ── 原本は `CHANGELOG.md`(2026-11-29 の節)。 */
    /** ⚠ **#2216 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-29-export-dataflow-bake`)を落とした ── 原本は `CHANGELOG.md`(2026-11-29 の節)。 */
    /** ⚠ **#2216 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-29-widget-bridge-views`)を落とした ── 原本は `CHANGELOG.md`(2026-11-29 の節)。 */
    /** ⚠ **#2216 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-29-chart-dataflow-source`)を落とした ── 原本は `CHANGELOG.md`(2026-11-29 の節)。 */
    /** ⚠ **#2216 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-28-note-sql-views`)を落とした ── 原本は `CHANGELOG.md`(2026-11-28 の節)。 */
    /** ⚠ **#2216 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-28-tool-size-compact-chart`)を落とした ── 原本は `CHANGELOG.md`(2026-11-28 の節)。 */
    /** ⚠ **#2216 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-28-attach-keeps-widget`)を落とした ── 原本は `CHANGELOG.md`(2026-11-28 の節)。 */
    /** ⚠ **#2214 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-28-chart-popout`)を落とした ── 原本は `CHANGELOG.md`(2026-11-28 の節)。 */
    /** ⚠ **#2210 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-27-chart-scroll-bind`)を落とした ── 原本は `CHANGELOG.md`(2026-11-27 の節)。 */
    /** ⚠ **#2210 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-27-gpu-chart`)を落とした ── 原本は `CHANGELOG.md`(2026-11-27 の節)。 */
    /** ⚠ **#2209 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-27-site-package`)を落とした ── 原本は `CHANGELOG.md`(2026-11-27 の節)。 */
    /** ⚠ **#722 で足した**(2026-12-17)。枠が満杯だったので、いちばん古い 1 件(`2026-11-27-widget-in-exported-html`)を落とした ── 原本は `CHANGELOG.md`(2026-11-27 の節)。 */
    /** ⚠ **#2197 で足した**(2026-12-14)。枠が満杯だったので、いちばん古い 1 件(`2026-11-27-widget-file-io`)を落とした ── 原本は `CHANGELOG.md`(2026-11-27 の節)。 */
    /** ⚠ **#2197 で足した**(2026-12-14)。枠が満杯だったので、いちばん古い 1 件(`2026-11-27-widget-permissions`)を落とした ── 原本は `CHANGELOG.md`(2026-11-27 の節)。 */
    /** ⚠ **#2186 で足した**(2026-12-07)。枠が満杯だったので、いちばん古い 1 件(`2026-11-27-asset-html-widget`)を落とした ── 原本は `CHANGELOG.md`(2026-11-27 の節)。 */
    /** ⚠ **#2182 で足した**(2026-12-07)。枠が満杯だったので、いちばん古い 1 件(`2026-11-27-neon-fade`)を落とした ── 原本は `CHANGELOG.md`(2026-11-27 の節)。 */
    /** ⚠ **#2170 で足した**(2026-12-07)。枠が満杯だったので、いちばん古い 1 件(`2026-11-27-polish-d`)を落とした ── 原本は `CHANGELOG.md`(2026-11-27 の節)。 */
    /** ⚠ **#2170 で足した**(2026-12-06)。枠が満杯だったので、いちばん古い 1 件(`2026-11-27-polish-c`)を落とした ── 原本は `CHANGELOG.md`(2026-11-27 の節)。 */
    /** ⚠ **#2177 で足した**(2026-12-06)。枠が満杯だったので、いちばん古い 1 件(`2026-11-27-polish-b`)を落とした ── 原本は `CHANGELOG.md`(2026-11-27 の節)。 */
    /** ⚠ **#2177 で足した**(2026-12-05)。枠が満杯だったので、いちばん古い 1 件(`2026-11-26-message-button-names`)を落とした ── 原本は `CHANGELOG.md`(2026-11-26 の節)。 */
    /** ⚠ **#1467 で足した**(2026-12-05)。枠が満杯だったので、いちばん古い 1 件(`2026-11-26-graph-gpu`)を落とした ── 原本は `CHANGELOG.md`(2026-11-26 の節)。 */
    /** ⚠ **#2177 で足した**(2026-12-05)。枠が満杯だったので、いちばん古い 1 件(`2026-11-26-3d-viewer`)を落とした ── 原本は `CHANGELOG.md`(2026-11-26 の節)。 */
    /** ⚠ **#2174 で足した**(2026-12-05)。枠が満杯だったので、いちばん古い 1 件(`2026-11-26-infinite-canvas`)を落とした ── 原本は `CHANGELOG.md`(2026-11-26 の節)。 */
    /** ⚠ **#2162 §3〜§6 で足した**(2026-12-04)。枠が満杯だったので、いちばん古い 1 件(`2026-11-26-html-widgets`)を落とした ── 原本は `CHANGELOG.md`(2026-11-26 の節)。 */
    /** ⚠ **#2162 で足した**(2026-12-04)。枠が満杯だったので、いちばん古い 1 件(`2026-11-26-rich-editing`)を落とした ── 原本は `CHANGELOG.md`(2026-11-26 の節)。 */
    /** ⚠ **#2153 で足した**(2026-12-04)。枠が満杯だったので、いちばん古い 1 件(`2026-11-26-word-format`)を落とした ── 原本は `CHANGELOG.md`(2026-11-26 の節)。 */
    /** ⚠ **#2153 段 2 で足した**(2026-12-04)。枠が満杯だったので、いちばん古い 1 件(`2026-11-26-page-layout`)を落とした ── 原本は `CHANGELOG.md`(2026-11-26 の節)。 */
    /** ⚠ **#2153 で足した**(2026-12-04)。枠が満杯だったので、いちばん古い 1 件(`2026-11-26-sync-selective`)を落とした ── 原本は `CHANGELOG.md`(2026-11-26 の節)。 */
    /** ⚠ **#2160 で足した**(2026-12-04)。枠が満杯だったので、いちばん古い 1 件(`2026-11-25-code-badge-gap`)を落とした ── 原本は `CHANGELOG.md`(2026-11-25 の節)。 */
    /** ⚠ **#2160 で足した**(2026-12-04)。枠が満杯だったので、いちばん古い 1 件(`2026-11-25-accent-neon`)を落とした ── 原本は `CHANGELOG.md`(2026-11-25 の節)。 */
    /** ⚠ **#2159 で足した**(2026-12-03)。枠が満杯だったので、いちばん古い 1 件(`2026-11-24-toolbar-fold`)を落とした ── 原本は `CHANGELOG.md`(2026-11-24 の節)。 */
    /** ⚠ **#2159 で足した**(2026-12-03)。枠が満杯だったので、いちばん古い 1 件(`2026-11-24-wide-window-layout`)を落とした ── 原本は `CHANGELOG.md`(2026-11-24 の節)。 */
    /** ⚠ **#2152 で足した**(2026-12-03)。枠が満杯だったので、いちばん古い 1 件(`2026-11-24-ui-audit-fixes`)を落とした ── 原本は `CHANGELOG.md`(2026-11-24 の節)。 */
    /** ⚠ **#2152 で足した**(2026-12-03)。枠が満杯だったので、いちばん古い 1 件(`2026-11-24-neon-blocks-focus`)を落とした ── 原本は `CHANGELOG.md`(2026-11-24 の節)。 */
    /** ⚠ **#2151 で足した**(2026-12-02)。枠が満杯だったので、いちばん古い 1 件(`2026-11-24-e2e-encryption`)を落とした ── 原本は `CHANGELOG.md`(2026-11-24 の節)。 */
    /** ⚠ **#2119 で足した**(2026-12-02)。枠が満杯だったので、いちばん古い 1 件(`2026-11-24-wording-unify`)を落とした ── 原本は `CHANGELOG.md`(2026-11-24 の節)。 */
    /** ⚠ **#2146 で足した**(2026-12-02)。枠が満杯だったので、いちばん古い 1 件(`2026-11-24-manual-old-links`)を落とした ── 原本は `CHANGELOG.md`(2026-11-24 の節)。 */
    /** ⚠ **#2119 で足した**(2026-12-01)。枠が満杯だったので、いちばん古い 1 件(`2026-11-23-sql-panes`)を落とした ── 原本は `CHANGELOG.md`(2026-11-23 の節)。 */
    /** ⚠ **#2146 で足した**(2026-12-01)。枠が満杯だったので、いちばん古い 1 件(`2026-11-23-app-window-default`)を落とした ── 原本は `CHANGELOG.md`(2026-11-23 の節)。 */
    /** ⚠ **#2141 で足した**(2026-12-01)。枠が満杯だったので、いちばん古い 1 件(`2026-11-23-message-popover`)を落とした ── 原本は `CHANGELOG.md`(2026-11-23 の節)。 */
    /** ⚠ **#2141 で足した**(2026-12-01)。枠が満杯だったので、いちばん古い 1 件(`2026-11-23-root-scroll`)を落とした ── 原本は `CHANGELOG.md`(2026-11-23 の節)。 */
    /** ⚠ **#2138 で足した**(2026-12-01)。枠が満杯だったので、いちばん古い 1 件(`2026-11-23-neon-glow`)を落とした ── 原本は `CHANGELOG.md`(2026-11-23 の節)。 */
    /** ⚠ **#2138 で足した**(2026-12-01)。枠が満杯だったので、いちばん古い 1 件(`2026-11-23-log-cards`)を落とした ── 原本は `CHANGELOG.md`(2026-11-23 の節)。 */
    /** ⚠ **#2136 で足した**(2026-11-30)。枠が満杯だったので、いちばん古い 1 件(`2026-11-22-tooltip-above`)を落とした ── 原本は `CHANGELOG.md`(2026-11-22 の節)。 */
    /** ⚠ **#2130 で足した**(2026-11-30)。枠が満杯だったので、いちばん古い 1 件(`2026-11-22-crumb-path-input`)を落とした ── 原本は `CHANGELOG.md`(2026-11-22 の節)。 */
    /** ⚠ **#2132 で足した**(2026-11-30)。枠が満杯だったので、いちばん古い 1 件(`2026-11-22-copy-html-source`)を落とした ── 原本は `CHANGELOG.md`(2026-11-22 の節)。 */
    /** ⚠ **#2119 で足した**(2026-11-30)。枠が満杯だったので、いちばん古い 1 件(`2026-11-22-mouse-back`)を落とした ── 原本は `CHANGELOG.md`(2026-11-22 の節)。 */
    /** ⚠ **#2131 で足した**(2026-11-30)。枠が満杯だったので、いちばん古い 1 件(`2026-11-22-ui-fix-b`)を落とした ── 原本は `CHANGELOG.md`(2026-11-22 の節)。 */
    /** ⚠ **#2115 で足した**(2026-11-29)。枠が満杯だったので、いちばん古い 1 件(`2026-11-22-ui-fix-a`)を落とした ── 原本は `CHANGELOG.md`(2026-11-22 の節)。 */
    /** ⚠ **#2120 で足した**(2026-11-29)。枠が満杯だったので、いちばん古い 1 件(`2026-11-22-sync-s3`)を落とした ── 原本は `CHANGELOG.md`(2026-11-22 の節)。 */
    /**
     * ⚠ **#1006(中身を残して作り直す)で足した**(2026-09-18。user 裁定
     *   「全部消さずに建て直す」「『捨てる』の上に置く」)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**
     *   (`2026-09-15-place-lines-pptx`)を落とした ── 原本は `CHANGELOG.md` に在る
     *   (配布済み: origin/main の b9507274)。
     */
    /**
     * ⚠ **壊れたときのボタンに説明を出した回**(2026-09-17。user 指摘
     *   「取り消せない操作に関わる所は、説明的な画面であるべきでは」)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**(`2026-09-15-sql-er`)を
     *   落とした ── 原本は `CHANGELOG.md` に在る(配布済み: origin/main の 939b21b9)。
     */
    /**
     * ⚠ **#986 段③(中身を捨ててまっさらにする)で足した**(2026-09-17。
     *   user 裁定「ボタンは推奨で作ってよいが、押したら説明と確認を出すこと」)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**
     *   (`2026-09-14-sql-input-lines`)を落とした ── 原本は `CHANGELOG.md` に在る
     *   (配布済み: origin/main の 4c8c9725)。
     */
    /**
     * 🔴 **配布済みなのに文面を 1 行直した**(2026-09-18。471a630d → b27ab53d)。
     *
     * ⚠ この entry は番地を字で案内していた ──
     *   「設定 の 書き出しと片づけ の「**中身を捨てて、まっさらにする**」に在ります」。
     * 🔴 #1006 でその見出しが「**壊れて直らないときの、最後の手**」へ変わったので、
     *   放っておくと**画面に無い字を探させる**(#996 で踏んだのと同じ型。
     *   いちばん助けが要る場面で、案内がそのまま行き止まりになる)。
     * 🔑 だから**届かなくてよい訂正**として直した ── 既読の user には届かないが、
     *   **これから読む人に嘘を出さない**。既読の人にはすぐ上の
     *   `2026-09-18-container-rebuild` が同じ見出しを名乗って届く。
     * ⚠ 訂正の記録は `CHANGELOG.md` の 2026-09-17 の節に置いてある。
     */
    /**
     * ⚠ **#978(大きさに GB の段)で足した**(2026-09-16。user 裁定「GB で出す」)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**(`2026-09-14-sql-rows-window`)を
     *   落とした ── 原本は `CHANGELOG.md` に在る(配布済み: origin/main の 44d8553d)。
     */
    /**
     * ⚠ **#682 段④b(DuckDB の部品が 41 メガへ)で足した**(2026-09-16)。枠(30 件)が
     *   満杯だったので、**いちばん古い 1 件**(`2026-09-14-sql-input-grow`)を落とした
     *   ── 原本は `CHANGELOG.md` に在る。
     * ⚠ **#986(壊れても戻せる)で足した**(2026-09-16)。同じく満杯だったので
     *   `2026-09-14-sql-input-keys` を落とした(配布済み: 86245d07)。
     * ⚠ **#682 段④c(parquet / json を調べる)で足した**(2026-09-16)。同じく満杯だったので
     *   `2026-09-14-sql-answer-to-file` を落とした(配布済み: a53609b8)。
     *   🔑 この 1 件は、1 つ前の `2026-09-16-duckdb-extensions` が書いた
     *   「parquet / json の部品はまだ使えません」を**訂正する側**でもある ──
     *   ⚠ 前の文面は**書き換えない**(既読の user にはもう届かないので、
     *   訂正は**新しい 1 件**として足す)。
     */
    // ⚠ 2026-09-27(#1081)で登記表から落ちた ── `2026-09-17-rescue-buttons-explain`。
    //   原本は `CHANGELOG.md` に在る。
    // ⚠ 2026-09-27(#1080)で登記表から落ちた ── `2026-09-17-container-reset`。
    //   原本は `CHANGELOG.md` に在る。
    // ⚠ 2026-09-27(#1051)で登記表から落ちた ── `2026-09-16-portable-size-guard`。
    //   原本は `CHANGELOG.md` に在る。
    // ⚠ 2026-09-27(#1044 段4)で登記表から落ちた ── `2026-09-16-size-in-gb`。
    //   原本は `CHANGELOG.md` に在る。
    // ⚠ 2026-09-26(#1044 段3)で登記表から落ちた ── `2026-09-16-duckdb-parquet-json`。
    //   原本は `CHANGELOG.md` に在る。
    // ⚠ 2026-09-26(#1044 段2)で登記表から落ちた ── `2026-09-16-duckdb-extensions`。
    //   原本は `CHANGELOG.md` に在る。
    // ⚠ 2026-09-26(#1038 台帳③ 段 J、C18)で登記表から落ちた ── `2026-09-16-rescue-restorable`。
    //   原本は `CHANGELOG.md` に在る。
    // ⚠ 2026-09-26(#1038 台帳③ 段 G、C13)で登記表から落ちた ── `2026-09-16-reorder-light`
    //   (#984「並べ替えの重さ」で足した分)。原本は `CHANGELOG.md` に在る。
    // ⚠ 2026-09-25(#1038 台帳③ 段 D / C4)で登記表から落ちた ── `2026-09-16-folder-place-keep`
    //   (#973「窓 2 つで同じ番号」で足した分)。原本は `CHANGELOG.md` に在る。
    // ⚠ 2026-09-25(#1038 台帳③ C1)で登記表から落ちた ── `2026-09-16-wide-csv-speed`
    //   (#968「広い csv の重さ」で足した分)。原本は `CHANGELOG.md` に在る。
    /**
     * ⚠ **#971 段④(4GB を超える書庫)で足した**(2026-09-16)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**(`2026-09-14-place-shape`)を
     *   落とした ── 原本は `CHANGELOG.md` に在る(配布済み: aacb256a)。
     */
    // ⚠ 2026-09-25(#1054 段② 3 つの帯を均一な正方形タイルへ): 枠を超えたので
    //    `2026-09-16-big-zip` を登記表から落とした(付いていた注記も一緒に消した ──
    //    訂正の経緯は CHANGELOG と git の履歴に在る) ── 原本は CHANGELOG.md の
    //    2026-09-16 の節に在る
    // ⚠ 2026-09-25(#1054 段① 図案の書体を Phosphor Duotone へ): 枠を超えたので
    //    `2026-09-16-write-quota`(#971 段②で足した物)を登記表から落とした ──
    //    原本は CHANGELOG.md の 2026-09-16 の節に在る
    // ⚠ 2026-09-25(#1042 一覧タブの矢印キー / ノートと面を Escape で閉じる): 枠を
    //    超えたので `2026-09-16-quota-watch`(#971 段②で足した物)を登記表から
    //    落とした ── 原本は CHANGELOG.md の 2026-09-16 の節に在る
    /**
     * ⚠ **#971 段③(調べる / 拾えるだけ取り出す)で足した**(2026-09-16)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**
     *   (`2026-09-14-repeat-move`)を落とした ── 原本は `CHANGELOG.md` に在る。
     * 🔑 **新しい id にした理由**:同じ日の `2026-09-16-db-broken-guard` は
     *   **既に main に在る = 配布済み**なので、そこへ足しても帯には 1 行も出ない。
     */
    // ⚠ 2026-09-25(#1046 ボタンの名前): 枠を超えたので
    //    `2026-09-16-db-rescue`(#971 段③で足した物。2026-09-18 に文面を 1 行訂正済み)
    //    を登記表から落とした ── 原本は CHANGELOG.md の 2026-09-16 の節に在る
    // ⚠ 2026-09-25(#1043 編集中でも別のノートを止めない): 枠を超えたので
    //    `2026-09-16-db-broken-guard`(#918 段⑤d-1 で足した物)を登記表から落とした
    //    ── 原本は CHANGELOG.md の 2026-09-16 の節に在る
    /**
     * ⚠ **#961(右の面を畳むと横スクロール)で足した**(2026-09-16)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**
     *   (`2026-09-13-sql-open-local-file`)を落とした(配布済み: d757603)。
     */
    // ⚠ 2026-09-21(#1032 ノートを閉じる): 枠を超えたので
    //    `2026-09-16-grip-no-h-scroll` を登記表から落とした ── この表は**登記表と
    //    同じ件数**でなければならないので、行もここから消す
    /**
     * ⚠ **#682 段③c(エンジンの選び所を常に出す)で足した**(2026-09-16)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**
     *   (`2026-09-13-sql-csv-attachment`)を落とした(配布済み: 71c808d)。
     */
    // ⚠ 2026-09-21(#1017 段③-2「これまでのお知らせ」の入口をシステムへ): 枠を
    //    超えたので `2026-09-16-sql-source-stays` を登記表から落とした ──
    //    この表は登記表と同じ件数でなければならないので行も消す(配布済み: CHANGELOG に原本)
    // ⚠ 2026-09-21(#1017 段③-1「システム」を型ごとの 6 節へ): 枠を超えたので
    //    `2026-09-16-wrap-selection` も登記表から落とした ──
    //    この表は登記表と同じ件数でなければならないので行も消す(配布済み: CHANGELOG に原本)
    // ⚠ 2026-09-21(段④b): 枠を超えたので `2026-09-16-bar-grey-fill` も
    //    登記表から落とした ── この表は登記表と同じ件数でなければならないので行も消す
    // ⚠ 2026-09-21(段②b): 枠を超えたので `2026-09-15-recording-duration-fix` も
    //    登記表から落とした ── この表は登記表と同じ件数でなければならないので行も消す
    // ⚠ 2026-09-21(段④a + 段②a): 枠を 2 件超えたので `2026-09-15-read-columns-crisp-rule` も
    //    登記表から落とした ── この表は登記表と同じ件数でなければならないので行も消す
    /**
     * ⚠ **#918 段②c/②d(行番号と色分け)で足した**(2026-09-14)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**(`2026-09-13-task-repeat-menu`)を
     *   落とした ── 落とす相手は **origin/main に在るもの**から選んだ(61ff45e)。
     */
    /**
     * ⚠ **#530 段③e(線を PowerPoint へ)で足した**(2026-09-15)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**(`2026-09-13-app-group-fold-all`)を
     *   落とした ── 原本は `CHANGELOG.md` に在る。
     */
    /**
     * ⚠ **#530 段③b(線の付く場所)で足した**(2026-09-15、user 裁定)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**(`2026-09-13-import-smart`)を
     *   落とした ── 原本は `CHANGELOG.md` に在る(配布済み: origin/main の f3e3d5b)。
     */
    /**
     * ⚠ **#530 段③a(板の付箋どうしを線で繋ぐ)で足した**(2026-09-14)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**(`2026-09-13-tile-reorder-mode`)を
     *   落とした ── 落とす相手は **origin/main に在るもの**から選んだ(61ff45e)。
     *   原本は `CHANGELOG.md` に在る。
     */
    /**
     * 🔴 **2026-09-15 に、配布済みのこの entry から 2 文を直した**(#530)。
     * ⚠ 「名前は…**英数字で書きます**」「名前に**英数字以外**を使ったのか」は、
     *   名前に日本語が使えるようになった時点で**嘘になった**。
     * 🔑 これはこの file の docstring の②(**届かなくてよい訂正**)である ──
     *   既読の user には届かないと認めたうえで、**これから読む人に嘘を出さない**。
     *   ⚠ 新しくできたことは、別の id(`2026-09-15-place-name-japanese`)で配る。
     *
     * 🔴 **2026-09-15 に、同じ entry をもう 1 文直した**(#530 段③e)──
     *   「線が出るのは読む画面だけで、**PowerPoint にはいまは付きません**」が、
     *   線を PowerPoint へ出せるようになった時点で**嘘になった**。
     *   ⚠ これも②(届かなくてよい訂正)である ── できるようになったことは
     *   別の id(`2026-09-15-place-lines-pptx`)で配る。
     */
    /**
     * ⚠ **#918 段③(件数上限を外す)で足した**(2026-09-14、user 要望)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**(`2026-09-13-tile-double-press`)を
     *   落とした ── 原本は `CHANGELOG.md` に在る。
     */
    /**
     * ⚠ **#918 段④(答えを file へ)で足した**(2026-09-14、user 要望)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**(`2026-09-12-tile-reorder`)を
     *   落とした ── 落とす相手は **origin/main に在るもの**から選んだ(60be7c9)。
     */
    /**
     * ⚠ **#918 段②b(打つ欄が打った行数に合わせて伸びる)で足した**(2026-09-14、user 裁定)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**(`2026-09-12-repeat-fixes`)を
     *   落とした ── 落とす相手は **origin/main に在るもの**から選んだ(115c6be)。
     */
    /**
     * ⚠ **#854 段③(取り込んだ .xlsx を SQL で調べる)で足した**(2026-09-14)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**(`2026-09-09-move-picker`)を
     *   落とした ── 落とす相手は **origin/main に在るもの**から選んだ(99e4465)。
     */
    /**
     * ⚠ **#852(左の探す欄の字)で足した**(2026-09-13、user 裁定「本文ごと探す」)。
     *   枠(30 件)が満杯だったので、**いちばん古い 1 件**
     *   (`2026-09-09-sql-polish2`)を落とした ── 落とす相手は
     *   **origin/main に在るもの**から選んだ(9d118e3)。
     */
    /**
     * ⚠ **#857 段②(目印の表)で足した**(2026-09-13)。枠(30 件)が満杯だったので、
     *   **いちばん古い 1 件**(`2026-09-09-sql-pane`)を落とした
     *   ── 落とす相手は **origin/main に在るもの**から選んだ(da1670f)。
     */
    /**
     * ⚠ **#856 段②(リンク先の印を取り込む)で足した**(2026-09-13)。
     * 🔑 枠(30 件)が満杯だったので、いちばん古い `2026-09-09-storage-where` を落とした
     *   ── **原本は CHANGELOG.md に在る**(`DROPPED` にも載せた)。
     */
    /**
     * ⚠ **#853 段①(本文の図案)で足した**(2026-09-13)。枠(30 件)が満杯だったので、
     *   **いちばん古い 1 件**(`2026-09-09-sql-csv`)を落とした
     *   ── 落とす相手は **origin/main に在るもの**から選んだ(8368eb9)。
     */
    /**
     * ⚠ **#884 段②(その場だけの開き方)で足した**(2026-09-13)。枠(30 件)が満杯だったので、
     *   **いちばん古い 1 件**(`2026-09-09-sql-guest`)を落とした
     *   ── 落とす相手は **origin/main に在るもの**から選んだ(b1979e5)。
     */
    /**
     * ⚠ **文面から「指の端末では長押し」を落としてある**(2026-09-13、着地前に実装を読んで判明)。
     * 🔴 **タイルの長押しは並べ替えモード**(`binder.ts` の `installLongPress` ──
     *   user 裁定 2026-09-13「長押しで並べ替えモード」)なので、このメニューは出ない。
     * 🔑 代わりに「指では出ない / 設定で切り替える」を 1 行足した ──
     *   **起きていないことを書かない**(お知らせの禁止 3)。
     */
    /**
     * ⚠ **#884 段①(アプリの開き方)で足した**(2026-09-13)。枠(30 件)が満杯だったので、
     *   **いちばん古い 1 件**(`2026-09-09-sql-to-note`)を落とした
     *   ── 落とす相手は **origin/main に在るもの**から選んだ(51d2a59)。
     */
    /**
     * ⚠ **#848(留めた枠でも添付の設定)で足した**(2026-09-13)。枠(30 件)が満杯
     *   だったので、**いちばん古い 1 件**(`2026-09-09-sql-guest`)を落とした
     *   ── 落とす相手は **origin/main に在るもの**から選んだ(b1979e5)。
     */
    /**
     * 🔴 **配った後に文面を直した ── 「届かなくてよい訂正」である**(2026-09-14、#884)。
     *
     * ⚠ 配った文面は「別の窓にすると、その窓は **PKC の仲間として並びます**」だったが、
     *   🔴 **これを 1 度も測っていなかった**(この箱では PKC を「アプリとして追加」した
     *   状態が作れず、headless は `popup` の指定を無視することがあるので窓の外寸でも
     *   言えない)。⚠ 嘘だと分かったのでもなく、**分かっているのは「測っていない」ことだけ**。
     * 🔑 だから**言い切るのをやめた**(逆を書いたのではない)── 直した字は
     *   「その窓がタスクバーやドックで PKC と並ぶかは、お使いの OS とブラウザによります」。
     * ⚠ **新しい id は作らない** ── 既読の user には届かないが、
     *   **これから読む人に測っていない主張を出さない**ための訂正である
     *   (この file の docstring の②)。実機で見ていただく分は **#438 の Q9**。
     */
    // ⚠ 2026-09-15(#948): 枠(30 件)を超えたので `2026-09-13-app-group-icon-palette` を
    //    登記表から落とした ── この表は**登記表と同じ件数**でなければならないので行も消す
    /**
     * ⚠ **#857 段③(群そのものの並べ替え)で足した**(2026-09-13)。枠(30 件)が
     *   満杯だったので、**いちばん古い 1 件**(`2026-09-09-archive-window`)を落とした
     *   ── 落とす相手は **origin/main に在るもの**から選んだ(4e2f94f)。
     */
    /**
     * ⚠ **#719(ヘルプの並び)で足した**(2026-09-06)。枠(10 件)は**まだ全部未配布**
     *   なので、押し出す相手を「もう配ったもの」から選べない ── **同じ主題の 2 件**
     *   (`2026-09-05-write-back-fresh` と `2026-09-05-scan-after-save`。
     *   どちらも「**保存の直後に古い内容が使われる**」話)を 1 件へ束ねて空けた。
     * ⚠ 束ねるときに**行を落とさない** ── 書き戻しの 3 行は全部畳んである(6 件の枠内)。
     */
    /**
     * ⚠ **#764(その場で計算)で足した**(2026-09-07)。枠(10 件)は満杯なので、
     *   **いちばん古い 1 件**(`2026-09-05-scan-after-save`)を落として空けた
     *   ── user 裁定 2026-09-06「これでよい(古い順に出す)」。
     * ⚠ 落とした 1 件は**まだ配っていない**が、原本は CHANGELOG に在る
     *   (`tests/docs-parity.test.ts` の `DROPPED` が等値で見ている)。
     * ⚠ **配る前に字を直した**(2026-09-07、user 報告「発火していない気がする」)──
     *   全角で打っても計算するようにしたので、その 1 文を足した。
     *   ⚠ さらに同日、user 裁定(#773「**計算式を含めて半角化して欲しい**」)で
     *   「答えは半角で出ます」→「**式ごと半角に直ります**」へ書き直した。
     *   🔑 観測点:`git show v3.2.0:src/features/notice/notice-log.ts | grep '^    id: '`
     *   に `2026-09-07` の id は 1 件も無い(= 誰の画面にも出ていない)。
     */
    /**
     * ⚠ **#782 で足した**(2026-09-07)。枠(10 件)は満杯で、**束ねられる相手が
     *   居なかった**ので(追記のスクロールは「追記欄を畳む」とも「表の升」とも
     *   別の話である)、**いちばん古い 1 件**(`2026-09-05-low-window-append`)を
     *   落として空けた ── user 裁定 2026-09-06「これでよい(古い順に出す)」。
     * ⚠ 落とした 1 件は**まだ配っていない**が、原本は CHANGELOG に在る
     *   (`tests/docs-parity.test.ts` の `DROPPED` が等値で見ている)。
     */
    /**
     * ⚠ **配る前に字を直した**(2026-09-07、#782 B の裁定を受けて)。
     *   1 稿目は「別の窓は動かない」だけだったが、user 裁定で
     *   「**追記した見出しや末尾にジャンプ**」が加わったので、
     *   **同じ話として束ねた**(枠を空けずに済む)。
     * 🔑 観測点:`git show v3.2.0:src/features/notice/notice-log.ts | grep "^    id: "`
     *   に `2026-09-07` の id は 1 件も無い(= 誰の画面にも出ていない)。
     */
    /**
     * ⚠ **#780 で足した**(2026-09-07)。枠(10 件)は満杯で**束ねられる相手が
     *   居なかった**(スクロールの話とも、引用の中の csv の話とも別である)ので、
     *   いちばん古い 1 件(`2026-09-05-paste-tsv-table`)を落として空けた ──
     *   user 裁定 2026-09-06「これでよい(古い順に出す)」。
     * ⚠ 落とした 1 件は**まだ配っていない**が、原本は CHANGELOG に在る。
     */
    /**
     * 🔴 **2026-09-08 に 3 件足した(user 報告を受けた作り直し)。**
     *
     * ⚠ 直す前は、この 3 つの話を**既に配ってある 09-06 の entry へ足していた** ──
     *   `2026-09-06-help-manual-first`(章の割り直し)/ `2026-09-06-primary-action`
     *   (#761)/ `2026-09-06-table-convert-touch`(#743)。
     *   🔴 `unreadNotices` は **id だけ**で既読を見るので、**帯には 1 行も出ない**。
     * 🔑 **「未配布」の観測点を直した** ── `git show v3.2.0:…` は**本番の tag**しか
     *   答えない。user が読むのは `/dev/` = main HEAD なので、判定は
     *   **「その id が main に入ったか」**である
     *   (`git log --oneline origin/main -S"<id>" -- src/features/notice/notice-log.ts`)。
     * ⚠ 枠(10 件)を空けるため、いちばん古い 3 件
     *   (`2026-09-06-table-cell-fixes` / `-reading-column` / `-table-convert-touch`)を
     *   登記表から落とした ── user 裁定 2026-09-06「古い順に出す」。原本は CHANGELOG。
     */
    /**
     * ⚠ **#779 段③(はじめかた)で足した**(2026-09-08)。枠(10 件)は満杯だったので、
     *   いちばん古い 1 件(`2026-09-06-primary-action`)を落として空けた
     *   ── user 裁定 2026-09-06「古い順に出す」。原本は CHANGELOG に在る。
     * 🔑 落とす相手は **main に入っている**もの(= もう配ったもの)から選んだ:
     *   `git log --oneline origin/main -S"2026-09-06-primary-action" -- src/features/notice/notice-log.ts`
     *   → f5c6b7c(2026-09-06 19:51)。
     */
    /**
     * ⚠ **#791(押せない理由の届け方)で足した**(2026-09-08、user 裁定)。
     * 🔑 枠を空けるため、いちばん古い 1 件(`2026-09-06-help-manual-first`)を落とした
     *   ── 落とす相手は **origin/main に在るもの**から選んだ(6dc610b、2026-09-06 21:51)。
     * ⚠ 直前の `2026-09-08-note-button-blocked` へ足したくなるが、**それは 91b1d00 で
     *   main に入っている = 配ってある**ので、足しても帯には出ない(この波の主題そのもの)。
     */
    /**
     * ⚠ **#789(dev 版の版の字に日時)で足した**(2026-09-08、user 裁定)。
     * 🔑 枠のためいちばん古い 1 件(`2026-09-06-math`)を落とした ── 落とす相手は
     *   **origin/main に在るもの**から選んだ(41ffeb0、2026-09-06)。原本は CHANGELOG。
     */
    /**
     * ⚠ **#779 段④(「そのほか」を 7 節へ)で足した**(2026-09-08、user 裁定)。
     * 🔑 枠のためいちばん古い 1 件(`2026-09-06-touch-cell-mark`)を落とした ──
     *   落とす相手は **origin/main に在るもの**から選んだ:
     *   `git log --oneline origin/main -S"2026-09-06-touch-cell-mark" -- src/features/notice/notice-log.ts`
     *   → fc72eb1。原本は CHANGELOG に在る。
     * ⚠ 直前の `2026-09-08-manual-chapters`(章の割り直し)へ足したくなるが、
     *   **91b1d00 で main に入っている = 配ってある**ので、足しても帯には出ない。
     */
    /**
     * ⚠ **#779 段⑥ / #793 条 4・5・6(user 裁定 2026-09-08)で足した。**
     * 🔑 枠のためいちばん古い 1 件(`2026-09-07-inline-calc`)を落とした ──
     *   落とす相手は **origin/main に在るもの**から選んだ(fc72eb1)。原本は CHANGELOG。
     */
    /**
     * ⚠ **#779 段⑧(本文の参照を押せる字にする)で足した**(2026-09-08、user 裁定)。
     * 🔑 枠のためいちばん古い 1 件(`2026-09-07-append-scroll`)を落とした ──
     *   落とす相手は **origin/main に在るもの**から選んだ(fef58d6)。原本は CHANGELOG。
     */
    /**
     * ⚠ **#757 / #702 で足した**(2026-09-08)。
     * 🔑 枠のためいちばん古い 1 件(`2026-09-07-csv-empty-cell`)を落とした ──
     *   落とす相手は **origin/main に在るもの**から選んだ(650d9ce)。原本は CHANGELOG。
     */
    /**
     * ⚠ **#751 / #753 / #766 / #759 で足した**(2026-09-08)。
     * 🔑 **枠を空けていない** ── 同じ束で `NOTICE_SHOW_MAX` を 10 → 30 へ上げたので、
     *   押し出す相手が居なくなった(それが #751 の当の直しである)。
     */
    /**
     * ⚠ **#750 I2(指で触る端末への合図)で足した**(2026-09-08)。
     * 🔑 **枠を空けていない** ── `NOTICE_SHOW_MAX` は 30 なので、まだ余っている。
     */
    /**
     * ⚠ **#684 ㋑(留めた枠へ落とした file)で足した**(2026-09-09)。枠(30 件)は
     *   まだ余っているので、押し出す相手は無い。
     * ⚠ 直前の 2 件(段③ / 段④)へ足したくなるが、**どちらも main に入っている**
     *   = 配ってあるので、足しても帯には 1 行も出ない(`unreadNotices` は id で見る)。
     */
    /**
     * ⚠ **#811(iPhone の user 報告)で足した**(2026-09-09)。枠(30 件)はまだ余っている。
     * 🔴 これは**知らせないと user が損をする**種類である ── 出ている間に書いたものは
     *   タブを閉じると消えるので、「見たことがある字」にしておく必要がある。
     */
    /** ⚠ **#812(iPhone の user 報告)で足した**(2026-09-09)。枠はまだ余っている。 */
    /**
     * ⚠ **#532 段 B(自分のパソコンで動かす)で足した**(2026-09-09)。枠(30 件)に
     *   余りが在るので、押し出した entry は無い。
     * 🔑 まだ配っていない(`git log --oneline origin/main -S"2026-09-09-selfhost-bundle"
     *   -- src/features/notice/notice-log.ts` が空)ので、main に入る前なら文面を直してよい。
     */
    /**
     * 🔴 **#532 段 C で足した**(2026-09-09)。⚠ **既配布の `-selfhost-bundle` へは足せない**
     *   ── `git log --oneline origin/main -S"2026-09-09-selfhost-bundle"` が `096944d` を返す
     *   (= もう `/dev/` に配ってある)ので、中身を変えても帯には 1 行も出ない。新しい id にした。
     * ⚠ 直前の版のマニュアルと `はじめに.txt` は「PKC3 の中からもう一度落とせます」と
     *   書いており、**それが誤りだった**(自分の origin から集めるので同じ物が落ちる)。
     */
    /**
     * ⚠ **#826(zip の一覧を別の窓へ)で足した**(2026-09-09、user 指摘
     *   「**別窓にはできないの？**」)。枠(30 件)はまだ余っている。
     * 🔴 これは**既に配った動きが変わる**種類である ── 「この画面に出ていたものが
     *   別の窓に出る」ので、知らせないと user は**壊れたと読む**。
     */
    /**
     * ⚠ **#681 段②(SQL で調べる面)で足した**(2026-09-09)。枠(30 件)はまだ余っている。
     * 🔑 まだ配っていない ── 観測点:`git log --oneline origin/main -S"2026-09-09-sql-pane"`
     *   が 0 件(= 誰の画面にも出ていないので、字はまだ直せる)。
     */
    /**
     * ⚠ **「保存中…」(#828 ①)で足した**(2026-09-09)。
     * 🔑 まだ配っていない ── `git log --oneline origin/main -S"2026-09-09-saving-line"` が 0 件。
     */
    /**
     * ⚠ **#837 K1/K2/K3(SQL の面の打ちやすさ)で足した**(2026-09-09)。
     * 🔑 枠(30 件)を超えたので、いちばん古い 1 件(`2026-09-08-dev-build-stamp`)を
     *   登記表から落とした ── 落とす相手は **origin/main に在るもの**から選んだ:
     *   `git log --oneline origin/main -S"2026-09-08-dev-build-stamp" -- src/features/notice/notice-log.ts`
     *   → 90d02df。原本は CHANGELOG.md に在る。
     */
    /**
     * ⚠ **#683 段①(録ったものの面)で足した**(2026-09-09)。
     * 🔑 枠(30 件)を超えたので、いちばん古い 1 件
     *   (`2026-09-08-manual-otherwise-split`)を登記表から落とした ── 落とす相手は
     *   **origin/main に在るもの**から選んだ:
     *   `git log --oneline origin/main -S"2026-09-08-manual-otherwise-split" -- src/features/notice/notice-log.ts`
     *   → c8bda7e。原本は CHANGELOG.md に在る。
     */
    /**
     * ⚠ **#809 の 4 件(落とし先と知らせの粗)で足した**(2026-09-09)。
     * 🔑 枠(30 件)を超えたので、いちばん古い 1 件(`2026-09-08-manual-terms`)を
     *   登記表から落とした ── 落とす相手は **origin/main に在るもの**から選んだ:
     *   `git log --oneline origin/main -S"2026-09-08-manual-terms" -- src/features/notice/notice-log.ts`
     *   → 8e8684b。原本は CHANGELOG.md に在る。
     */
    /**
     * ⚠ **#813(居場所のプルダウンをやめる)で足した**(2026-09-09)。
     * 🔑 枠(30 件)を超えたので、いちばん古い 1 件(`2026-09-08-manual-jump`)を
     *   登記表から落とした ── 観測点:
     *   `git log --oneline origin/main -S"2026-09-08-manual-jump" -- src/features/notice/notice-log.ts`
     *   → bcc0b0a。原本は CHANGELOG.md に在る。
     */
    /**
     * ⚠ **#770 段②(タイルの目印を絵から選ぶ)で足した**(2026-09-12)。
     * ⚠ 枠(30 件)は満杯だったので、**いちばん古い 1 件**
     *   (`2026-09-08-capture-split-12h`)を落として空けた ──
     *   user 裁定 2026-09-06「これでよい(古い順に出す)」。
     * 🔑 落とす相手は**配ってある物**から選んだ:
     *   `git log --oneline origin/main -S"2026-09-08-capture-split-12h" …` → b77cb10。
     *   原本は CHANGELOG に在る(`tests/docs-parity.test.ts` の `DROPPED` が等値で見る)。
     */
    /**
     * ⚠ **#281(組み込みタイルの目印)で足した**(2026-09-12。user 裁定
     *   「案のとおりでいい、Office は文書で」)。
     * 🔑 **枠を空けた** ── `NOTICE_SHOW_MAX`(30)が満杯だったので、
     *   **配布済みの最古 1 件**(`2026-09-08-prose-align-and-keys`、bc738d2)を
     *   登記表から落とした。原本は CHANGELOG に在る。
     */
    /**
     * ⚠ **#858(スクロールバー)で足した**(2026-09-12)。枠(30 件)は満杯なので、
     *   **いちばん古い 1 件**(`2026-09-08-cell-tap-hint`)を落として空けた。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-cell-tap-hint" …` → 9295f06
     *   ⚠ その行には `'main'` の印が付いていなかった ── **印は手で足す物なので遅れる**。
     *   落とす相手は印ではなく `origin/main` を引いて決めた。
     */
    /**
     * ⚠ **#855 段 0(繰り返しの直し)で足した**(2026-09-12)。枠(30 件)は満杯なので、
     *   **いちばん古い 1 件**(`2026-09-08-file-drop-place`)を落として空けた。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-file-drop-place" …` → 88d1a1f
     */
    /**
     * ⚠ **#857 段①(タイルの並べ替え)で足した**(2026-09-12)。枠(30 件)は満杯なので、
     *   **いちばん古い 1 件**(`2026-09-08-block-handoff`)を落として空けた。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-08-block-handoff" …` → f9a3d79
     */
    /**
     * ⚠ **#857 段①b(ダブルタップで開く)で足した**(2026-09-13)。枠(30 件)は満杯なので、
     *   **いちばん古い 1 件**(`2026-09-09-file-drop-pinned`)を落として空けた。
     * 🔑 配布済み:`git log --oneline origin/main -S"2026-09-09-file-drop-pinned" …` → e793190
     */
    /**
     * ⚠ **#857 段④の仕上げ(すべて畳む)で足した**(2026-09-13)。
     * 🔑 **同じ日に main へ入った**(PR #869 → f9b8965)ので印を付けた ──
     *   これ以降は文面を触らない(変えても既読の user には届かない)。
     */
    // ⚠ 2026-09-15(#530 段③e 線を PowerPoint へ): 枠(30 件)を超えたので
    //    `2026-09-13-app-group-fold-all` を登記表から落とした ── この表は
    //    **登記表と同じ件数**でなければならないので、行もここから消す
    // ⚠ 2026-09-15(#530 名前に日本語): 枠(30 件)を超えたので
    //    `2026-09-13-app-group-fold` を登記表から落とした ── この表は**登記表と同じ件数**
    //    でなければならないので、行もここから消す(原本は CHANGELOG.md に在る)
    // ⚠ 2026-09-14(#683 段②a 録音の切り出し): 枠(30 件)を超えたので
    //    `2026-09-11-material-icons` を登記表から落とした(配布済み: origin/main の 76a01ab)
    // ⚠ 2026-09-14(#855 決4 繰り返しを掴んで動かす): 枠(30 件)を超えたので
    //    `2026-09-09-drop-and-notice` を登記表から落とした ── この表は**登記表と同じ件数**
    //    でなければならないので、行もここから消す(配布済み: origin/main の 99e4465)
    // ⚠ 2026-09-13(#770 ④ 絵の一覧を畳む): 枠(30 件)を超えたので
    //    `2026-09-09-captures` を登記表から落とした ── この表は**登記表と同じ件数**
    //    でなければならないので、行もここから消す(配布済み: origin/main の 99e4465)
    // ⚠ 2026-09-13(#855 決1 予定の札を指で動かす): 枠(30 件)を超えたので
    //    `2026-09-09-saving-line` を登記表から落とした ── この表は**登記表と同じ件数**
    //    でなければならないので、行もここから消す(配布済み: origin/main の 9d118e3)
    // ⚠ 2026-09-13(#854 段② 手持ちのファイルを開く): 枠(30 件)を超えたので
    //    `2026-09-09-open-scan` を登記表から落とした ── この表は**登記表と同じ件数**
    //    でなければならないので、行もここから消す(配布済み: origin/main の 698446e)
    /**
     * ⚠ **#278 段②(本文の電話番号)で足した**(2026-09-09)。
     * 🔑 まだ配っていない ── `git log --oneline origin/main -S"2026-09-09-phone-links"` が 0 件。
     */
    // ⚠ 2026-09-13(#884 段②): 枠を超えたので `2026-09-09-sql-polish` を登記表から
    //    落とした ── この表は**登記表と同じ件数**でなければならないので、行もここから消す
    /**
     * ⚠ **#684 段③(別のノートへ持っていく)で足した**(2026-09-08)。枠(30 件)は
     *   16 件しか埋まっていないので、押し出す相手は無い。
     * ⚠ 2026-09-09 に **main へ入った**(PR #808 → f9a3d79)ので、印を付けた
     *   ── 中身を変えても既読の user には届かない。
     */
    /**
     * ⚠ **#791 ③ / #766 D-2 で足した**(2026-09-08)。
     * 🔑 **枠を空けていない** ── `NOTICE_SHOW_MAX` は 30 なので、まだ余っている。
     */
    // ⚠ 下の 3 件は 91b1d00(2026-09-08 05:03)で main へ入った = 配ってある
    // ⚠ 2026-09-09(#681 の着地前レビューの直し): 枠を超えたので
    //    `2026-09-08-note-button-blocked` を登記表から落とした(この表は登記表と同じ件数)
    // ⚠ 2026-09-09(#681 段③ の 2 つ目): 枠を超えたので `2026-09-08-table-convert-quote` を
    //    登記表から落とした ── この表は**登記表と同じ件数**でなければならないので行も消す
    // ⚠ 2026-09-07(#764): 枠 10 を超えたので `2026-09-05-scan-after-save` を
    //    登記表から落とした(いちばん古い 1 件 ── user 裁定「古い順に出す」)
    // ⚠ 2026-09-06(#750 I2): 枠 10 を超えたので `2026-09-05-a11y-theme-keys` を
    //    登記表から落とした ── この表は登記表と同じ件数でなければならない
    // ⚠ 落とした entry の注記(訂正の経緯)は CHANGELOG と git の履歴に在る ── ここには残さない
    // ⚠ 2026-09-06(#707): 枠 10 を超えたので `2026-09-05-empty-list-and-touch` を
    //    登記表から落とした ── この表は**登記表と同じ件数**でなければならないので、
    //    行もここから消す(残すと「登記表と表の件数が違う」で落ちる)
  ];

  const digest = (n: { title: string; items: readonly string[] }): string =>
    createHash('sha256').update(JSON.stringify([n.title, n.items])).digest('hex').slice(0, 8);

  it('🔴 既に配った文面が変わっていない(変えても既読の user には届かない)', () => {
    // 空振り防止 ── 表が空 / 件数が食い違う形で「全部一致した」と言わない
    expect(KNOWN.length, '登記表と表の件数が違う ── 足した entry を表に足していない').toBe(
      NOTICES.length,
    );
    const map = new Map(KNOWN.map(([id, d]) => [id, d]));
    /**
     * 🔑 **空振り防止 ── 指紋が本当に中身を見ている**(#930)。
     * ⚠ 印の分岐を外したので、「印が 1 つも無い」を見ていた空振り防止も消えた ──
     *   代わりに**指紋そのもの**が中身で動くことを、その場で確かめる
     *   (`digest` が定数を返す変異は、これで落ちる)。
     */
    expect(
      digest({ title: 'あ', items: ['x'] }),
      '指紋が中身を見ていない ── この test は何も守っていない',
    ).not.toBe(digest({ title: 'い', items: ['x'] }));
    expect(digest({ title: 'あ', items: ['x'] })).not.toBe(digest({ title: 'あ', items: ['y'] }));
    const drift: string[] = [];
    for (const n of NOTICES) {
      const want = map.get(n.id);
      if (want === undefined) {
        drift.push(`${n.id}: 表に無い(足したなら ['${n.id}', '${digest(n)}'] を足す)`);
        continue;
      }
      if (want !== digest(n))
        /**
         * 🔴 **言い分けをしない**(#930)── この計器は「配ったかどうか」を知らない。
         * 🔑 だから**確かめる 1 行をその場に出す**。知らない物を知っている顔で言うより、
         *   1 行打たせるほうが安い(壊れた計器は、無い計器より悪い)。
         */
        drift.push(
          `${n.id}: 文面が変わっている(${want} → ${digest(n)})` +
            ' ── ⚠ **もう配っていれば、直しても既読の user には届かない。**' +
            ` まず確かめる: git log --oneline origin/main -S"${n.id}" -- src/features/notice/notice-log.ts` +
            ' / 🔴 1 行でも出たら配布済み ── この行は直さず、新しい id を作る' +
            '(どうしても届かなくてよい訂正なら、その理由を注記に書いてからこの行を直す)' +
            ' / 🟢 0 行なら、まだ配っていないので、この行を直してよい',
        );
    }
    expect(drift).toEqual([]);
  });
});

/**
 * 🔴 **登記表に在るものは、全部アプリから読める**(#596 E ── 案⑴)。
 *
 * ## 直す前(2026-08-29 の実測)
 *
 * 登記表は **20 件**持つのに、帯もヘルプも **10 件**しか出さなかった
 * (`recentNotices` の既定 = `NOTICE_SHOW_MAX`)── つまり **10 件が
 * アプリのどこからも読めない**まま配られていた(今日配ったものの半分を含む)。
 * ⚠ 足した人には見えない ── 1 件足すと、いちばん古い 1 件が**黙って窓の外へ出る**。
 *
 * ## 直した形
 *
 * 🔑 `NOTICE_KEEP_MAX` を `NOTICE_SHOW_MAX` と**同じ数**にした。
 *   ⚠ 2 倍だった理由は「**原本は残す**」だが、その役目はいま `CHANGELOG.md` が担う。
 *   ⚠ **user から見える所は 1px も変わらない**(その 10 件はもともと出ていない)。
 *
 * ## だから守るのは「押し出しの一覧」ではなく「押し出しが起きないこと」
 *
 * ⚠ 1 稿目は**読めない entry を等値で名指し**する形だった ── それは
 *   「読めないものが在る」を**前提にした**計器である。前提ごと消したので、
 *   **0 件であること**を見る形へ書き換えた。
 */
describe('登記表と画面のずれ(#596 E)', () => {
  it('🔴 どこにも出ない entry が 1 件も無い', () => {
    const shown = new Set(recentNotices(NOTICES).map((n) => n.id));
    expect(
      NOTICES.filter((n) => !shown.has(n.id)).map((n) => n.id),
      'アプリから読めない entry が生まれた ── 登記表を切るか、出す数を増やす',
    ).toEqual([]);
  });

  it('⚠ 空振り防止 ── 登記表も出る側も、本当に中身がある', () => {
    // ⚠ 0 件どうしなら上の検査は常に真になる
    expect(NOTICES.length, '登記表が空(空振り)').toBeGreaterThanOrEqual(5);
    expect(recentNotices(NOTICES)).toHaveLength(NOTICES.length);
  });

  /**
   * 🔴 **上限を超えたら、超えた分が読めなくなる**ことを、その場で見せる。
   * ⚠ これが無いと「登記表を 11 件にしても誰も鳴らない」── 上の検査は
   *   `recentNotices` を通すので、**11 件目が黙って落ちる**だけである。
   */
  it('🔴 上限を 1 件超えると、いちばん古い 1 件が読めなくなる(だから超えさせない)', () => {
    /**
     * ⚠ **足すのは先頭である**(2026-08-29 の着地前レビュー C)。
     *   1 稿目は末尾へ足していたが、手順書は「`NOTICES` の**先頭**に 1 件足す」
     *   (`.claude/skills/notice-writing/SKILL.md`)── 末尾に足す形は**現実には起きない**。
     * 🔑 そして実際に落ちるのは「足した分」ではなく **いちばん古い既存の 1 件**である
     *   ── 足した人から見て**自分が押し出した物が見えない**のが、この欠陥の顔だった。
     */
    /**
     * ⚠ **日付は「いちばん新しい既存 entry より後」にする**(2026-09-02 に直した)。
     *   `recentNotices` は id(= 日付が前置き)の降順で切るので、fixture が
     *   古い日付だと**押し出されるのは fixture 自身**になり、この test は
     *   「足した分が見えない」を主張してしまう(空振りではないが、**別の主張**)。
     */
    /**
     * ⚠ **登記表をいったん上限ちょうどまで埋める**(2026-09-08、#751)。
     *   直す前は `NOTICES`(= その日の在庫)が上限そのものだったので足すだけで
     *   超えたが、**上限を 30 へ上げた瞬間にこの test は何も押し出さなくなった**
     *   ── 落ちてはくれたが、主張(「超えると 1 件読めなくなる」)は
     *   **在庫の数に寄りかかっていた**(CLAUDE.md §1「前提を検算してから比べる」)。
     * 🔑 だから**その場で上限まで埋める**。⚠ 埋める分は**全部より古い日付**にする
     *   ── そうしないと押し出されるのが埋め草自身になり、別の主張になる。
     */
    const fillerCount = NOTICE_KEEP_MAX - NOTICES.length;
    /**
     * ⚠ **登記表と同じ「新しい順」で並べる**(1 稿目は逆順に作って落ちた)──
     *   `atCap` の**末尾がいちばん古い**でなければ、下の期待値が別の物を指す。
     */
    const filler = Array.from({ length: fillerCount }, (_, i) => ({
      id: `2020-01-${String(fillerCount - i).padStart(2, '0')}-filler`,
      title: `古い ${i}`,
      items: ['埋め草です。'],
    }));
    const atCap = [...NOTICES, ...filler];
    // 空振り防止 ── ちょうど上限でなければ「1 件超えた」を見ていない
    expect(atCap.length, '登記表を上限ちょうどまで埋められていない').toBe(NOTICE_KEEP_MAX);
    // 空振り防止 ── 末尾がいちばん古いこと(期待値がここを指す)
    expect(
      recentNotices(atCap).at(-1)?.id,
      '末尾がいちばん古くない ── 期待値が別の物を指す',
    ).toBe(atCap[atCap.length - 1]!.id);
    const over = [
      { id: '2026-12-31-over', title: '新しく足した分', items: ['先頭に足しました。'] },
      ...atCap,
    ];
    const shown = new Set(recentNotices(over).map((n) => n.id));
    expect(over.filter((n) => !shown.has(n.id)).map((n) => n.id)).toEqual([
      atCap[atCap.length - 1]!.id,
    ]);
  });
});

/**
 * 🔴 **お知らせも「配信」としてメッセージに残る**(設計 doc §7、段②b)。
 *
 * ⚠ 守るのは:①初めて出したとき 1 回だけ post する ②同じ id を再描画しても
 *   2 回目は post しない ③再起動(= 新しい `createAnnounce`)しても、
 *   既に配信済みの id は post しない(冪等が localStorage で持続する)。
 */
describe('お知らせ → メッセージ「配信」(段②b)', () => {
  it('🔴 初めて出したときに 1 回だけ post する(kind: delivery, title を text に)', () => {
    const postSpy = vi.spyOn(appMessagePost, 'post').mockImplementation(() => {});
    try {
      const a = createAnnounce(region, new NoticeStore(memory()), NOTES);
      a.present();
      expect(postSpy).toHaveBeenCalledTimes(1);
      expect(postSpy.mock.calls[0]?.[0]).toMatchObject({
        kind: 'delivery',
        source: 'notice',
        text: '新しい方',
      });
    } finally {
      postSpy.mockRestore();
    }
  });

  it('🔴 同じ 1 件を再描画しても、2 回目は post しない', () => {
    const postSpy = vi.spyOn(appMessagePost, 'post').mockImplementation(() => {});
    try {
      const a = createAnnounce(region, new NoticeStore(memory()), NOTES);
      a.present();
      a.present();
      a.present();
      expect(postSpy, '再描画のたびに配信し直している').toHaveBeenCalledTimes(1);
    } finally {
      postSpy.mockRestore();
    }
  });

  it('🔴 起動をまたいでも、配信済みの id はもう post しない(localStorage で持続)', () => {
    const postSpy = vi.spyOn(appMessagePost, 'post').mockImplementation(() => {});
    try {
      // 1 度目の起動
      createAnnounce(region, new NoticeStore(memory()), NOTES).present();
      expect(postSpy).toHaveBeenCalledTimes(1);
      postSpy.mockClear();

      // 🔴 まだ既読は付いていない(既読を鍵にしていないことの前提 ── 空振り防止)
      const store2 = new NoticeStore(memory());
      expect(store2.seenIds(), '前提: 既読が付いていない').toEqual([]);

      // 2 度目の起動(新しい region / 新しい NoticeStore ── だが localStorage は同じ)
      const region2 = document.createElement('section');
      region2.hidden = true;
      document.body.append(region2);
      createAnnounce(region2, store2, NOTES).present();
      expect(postSpy, '起動をまたいで配信し直している').not.toHaveBeenCalled();
    } finally {
      postSpy.mockRestore();
    }
  });

  it('新しい 1 件は、古い方が配信済みでも post する(id ごとの冪等)', () => {
    const postSpy = vi.spyOn(appMessagePost, 'post').mockImplementation(() => {});
    try {
      const store = new NoticeStore(memory());
      // 「新しい方」を配信済みにしておく
      createAnnounce(region, store, NOTES).present();
      expect(postSpy).toHaveBeenCalledTimes(1);
      postSpy.mockClear();
      // 「新しい方」を読んだことにして、「古い方」を出す
      store.markSeen(['2026-08-08-b'], NOTES);
      const region2 = document.createElement('section');
      document.body.append(region2);
      createAnnounce(region2, store, NOTES).present();
      expect(postSpy).toHaveBeenCalledTimes(1);
      expect(postSpy.mock.calls[0]?.[0]).toMatchObject({ text: '古い方' });
    } finally {
      postSpy.mockRestore();
    }
  });
});

/**
 * 🔴 **この端末で初めて開いたとき**(台帳 #1852 束 L2。依頼 96-1 A)。
 *
 * 直す前は、初めて開くと「お知らせ(残り 50 件)」が出た。使ったことのない機能の変更点を 49 回送るか、閉じて全部読んだことにするかだった。
 * いまは出さずに読んだことにする(消すのではない ── システムの「お知らせ」には残る)。
 */
describe('🔴 初めて開いた端末にはお知らせを出さない(依頼 96-1)', () => {
  it('既読の記録がまったく無い端末では、出さずに全部を読んだことにする(対照:記録が在れば出る)', () => {
    const first = new NoticeStore(memory(true));
    createAnnounce(region, first, NOTES).present();
    expect(region.hidden, '初めてなのに帯が出ている').toBe(true);
    expect(first.seenIds().slice().sort(), '読んだことになっていない(次に開くとまた出る)').toEqual(
      NOTES.map((n) => n.id).sort(),
    );
    // 対照群:同じ登記表でも、既読の記録が在る端末(= 初めてではない)には出る
    region.hidden = true;
    createAnnounce(region, new NoticeStore(memory(false)), NOTES).present();
    expect(region.hidden, '対照が出ていない(上の検査が何も見ていない)').toBe(false);
  });

  it('🔴 一度読んだことにしたあと、新しいお知らせが登記されれば出る(初めての扱いは 1 回だけ)', () => {
    const st = memory(true);
    createAnnounce(region, new NoticeStore(st), NOTES).present();
    expect(region.hidden).toBe(true);
    // 次の起動(同じ保存)に新しい 1 件が増えた
    const next: Notice[] = [{ id: '2026-09-09-c', title: '更に新しい', items: ['つぎの話'] }, ...NOTES];
    createAnnounce(region, new NoticeStore(st), next).present();
    expect(region.hidden, '2 回目の起動でも黙っている').toBe(false);
    expect(
      [...region.querySelectorAll('[data-pkc-announce]')].map((e) => e.getAttribute('data-pkc-announce')),
    ).toEqual(['2026-09-09-c']);
  });

  it('「今後は出さない」を選んだ記録が在る端末は、初めてではない(読んだことにしない)', () => {
    const st = memory(true);
    st.set('pkc3.notices.off', '1');
    const store = new NoticeStore(st);
    expect(store.settleFirstRun(NOTES)).toBe(false);
    expect(store.seenIds(), '出さない設定の人の既読を書き換えた').toEqual([]);
  });

  it('🔴 settleFirstRun は 1 回だけ効く', () => {
    const store = new NoticeStore(memory(true));
    expect(store.settleFirstRun(NOTES)).toBe(true);
    expect(store.settleFirstRun(NOTES)).toBe(false);
  });
});

/**
 * 🔴 **カードから、過去のお知らせの一覧へ行ける**(依頼 80-2 B)。
 * 直す前は「過去のお知らせは「システム」から読めます」と字で書いてあるだけで、押せる物が無かった。
 */
describe('🔴 お知らせのカードの「お知らせの一覧を開く」(依頼 80-2)', () => {
  it('カードに、ヘルプと同じ受け手(open-system-notices)のボタンが在る', () => {
    createAnnounce(region, new NoticeStore(memory()), NOTES).present();
    const btn = region.querySelector<HTMLElement>('[data-pkc-action="open-system-notices"]');
    expect(btn, 'カードに一覧へ行くボタンが無い').not.toBeNull();
    expect(btn?.textContent).toBe('お知らせの一覧を開く');
  });

  it('押すとシステムが開き、カードはしまう(読んだことにはしない)', async () => {
    const { Dispatcher } = await import('../../src/adapter/state/dispatcher');
    const d = new Dispatcher();
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [], relations: [] });
    const root = document.createElement('div');
    document.body.append(root);
    const band = document.createElement('section');
    // 本物の器(shell.ts)と同じ印 ── カードの中から押されたかは、この領域の内側かで決める
    band.setAttribute('data-pkc-region', 'announce');
    root.append(band);
    const store = new NoticeStore(memory());
    const announce = createAnnounce(band, store, NOTES);
    announce.present();
    const calls: string[] = [];
    const stop = bindActions(root, d, {
      hideAnnounce: () => announce.hide(),
      dismissAnnounce: () => calls.push('dismiss'),
    });
    band.querySelector<HTMLElement>('[data-pkc-action="open-system-notices"]')!.click();
    expect(d.getState().viewMode, 'システムが開いていない').toBe('settings');
    expect(band.hidden, 'カードがしまわれていない(スマホでは一覧が下に隠れる)').toBe(true);
    expect(store.seenIds(), '読んだことにした(次に開いたとき出ない)').toEqual([]);
    expect(calls).toEqual([]);
    stop();
  });

  it('カード以外(ヘルプなど)から押しても、カードは巻き込まない', async () => {
    const { Dispatcher } = await import('../../src/adapter/state/dispatcher');
    const d = new Dispatcher();
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [], relations: [] });
    const root = document.createElement('div');
    document.body.append(root);
    const band = document.createElement('section');
    root.append(band);
    const announce = createAnnounce(band, new NoticeStore(memory()), NOTES);
    announce.present();
    const outside = document.createElement('button');
    outside.setAttribute('data-pkc-action', 'open-system-notices');
    root.append(outside);
    const stop = bindActions(root, d, { hideAnnounce: () => announce.hide() });
    outside.click();
    expect(band.hidden, '関係ない所から押したのにカードが消えた').toBe(false);
    stop();
  });
});
