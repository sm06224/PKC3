/** @vitest-environment happy-dom */
/**
 * 🔴 **フラグの面**(P11。user 指示 2026-08-07「設定とフラグは別々で見えるように」)。
 *
 * ## この test が守るもの
 *
 * - **設定とは別の面**であること(裁定 Q3)── 同じ画面の節に戻ったら落ちる
 * - **畳む条件が画面に出る**こと ── flag の約束は「いつ消えるか隠さない」
 * - **URL で上書き中でも押せる**(user 指摘 2026-08-08「フラグ適用順と再起動を
 *   促す順序があるんだから、本質的にロック不要」)── 押したら保存して読み込み直す
 * - 🔴 **器を捨てない** ── この repo が 3 度踏んだ罠(情報ペイン / ファイラ /
 *   本文の面)。押される寸前のボタンが別 node になると binder が黙って捨てる
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { FlagsRenderer } from '../../src/adapter/ui/render/flags';
import { appFlags, FlagStore } from '../../src/adapter/platform/flag-store';
import { defineFlag, FLAG_BUDGET, FLAG_CAPTURE, FLAG_EMBED } from '../../src/features/flags';
import { embedFlagOffText } from '../../src/adapter/ui/render/settings/embed-origins';

// ⚠ この test 専用の宣言(`src` の予算には数えられない)
const A = defineFlag('test.pane.a', {
  default: false,
  foldWhen: 'この test が消えるとき',
  summary: '見本の切替 A',
});

let region: HTMLElement;
beforeEach(() => {
  localStorage.clear();
  document.body.textContent = '';
  region = document.createElement('div');
  document.body.append(region);
});

describe('フラグの面', () => {
  it('題名と、設定との違いの説明が出る', () => {
    new FlagsRenderer(region, new FlagStore('')).render();
    expect(region.querySelector('[data-pkc-field="pane-title"]')?.textContent).toBe('フラグ');
    const note = region.querySelector('[data-pkc-field="flags-note"]')?.textContent ?? '';
    // ⚠ 「開発者向け」だけだと、パワーユーザーが自分は対象外だと思う
    expect(note, '「いつか畳まれる」ことが書かれていない').toContain('廃止され');
  });

  it('🔴 宣言した flag が一覧に出て、畳む条件も出る', () => {
    new FlagsRenderer(region, new FlagStore('')).render();
    const row = region.querySelector(`[data-pkc-flag="${A.name}"]`);
    expect(row, 'flag が一覧に出ていない').not.toBeNull();
    const folds = [...region.querySelectorAll('[data-pkc-field="flag-fold"]')].map(
      (e) => e.textContent ?? '',
    );
    // 🔑 「いつ消えるか」を隠さないのが flag の約束
    expect(folds.some((t) => t.includes(A.foldWhen)), '畳む条件が画面に出ていない').toBe(true);
  });

  it('⚠ 件数は「切り替えられるもの N 件(上限 15)」── オンにした数に読めない形', () => {
    new FlagsRenderer(region, new FlagStore('')).render();
    const sum = region.querySelector('[data-pkc-field="flags-summary"]')?.textContent ?? '';
    expect(sum, '上限が出ていない').toContain(`(上限 ${FLAG_BUDGET})`);
    expect(sum).toMatch(/^切り替えられるもの \d+ 件/);
    expect(sum, '「使用中」はオンの数に読める').not.toContain('使用中');
  });

  it('🔴 「廃止する条件」に英語の内部語(Bookmarklet / flag / document.modelContext)が出ない', () => {
    new FlagsRenderer(region, new FlagStore('')).render();
    const folds = [...region.querySelectorAll('[data-pkc-field="flag-fold"]')]
      .map((e) => e.textContent ?? '')
      .join('\n');
    expect(folds.length, '畳む条件が 1 件も出ていない').toBeGreaterThan(0);
    expect(folds).not.toMatch(/Bookmarklet|flag|modelContext/);
    // 実物の宣言そのものも見る(画面に出ない宣言が混じっても気づく)
    expect(`${FLAG_EMBED.foldWhen}${FLAG_CAPTURE.foldWhen}`).not.toMatch(/Bookmarklet|flag|modelContext/);
  });

  it('🔴 埋め込みの許可の節は、オンにする場所と自動で読み込み直すことを言う(「再起動してください」と言わない)', () => {
    const t = embedFlagOffText();
    expect(t).toContain('フラグの画面でオンにしてください');
    expect(t).toContain('自動で読み込み直します');
    expect(t).not.toContain('再起動');
  });

  it('切り替えると保存され、画面にも映る', () => {
    const store = new FlagStore('');
    const r = new FlagsRenderer(region, store);
    r.render();
    const box = region.querySelector<HTMLInputElement>(`[data-pkc-flag="${A.name}"]`)!;
    expect(box.checked).toBe(false);
    r.setFlag(A.name, true);
    expect(box.checked, '画面に映っていない').toBe(true);
    expect(new FlagStore('').isOn(A.name), '保存されていない').toBe(true);
  });

  it('🔴 すべて既定に戻すと、保存も画面も戻る', () => {
    const store = new FlagStore('');
    const r = new FlagsRenderer(region, store);
    r.render();
    r.setFlag(A.name, true);
    r.resetFlags();
    expect(region.querySelector<HTMLInputElement>(`[data-pkc-flag="${A.name}"]`)!.checked).toBe(
      false,
    );
    expect(localStorage.getItem('pkc3.flags'), '保存が残っている').toBeNull();
  });

  /**
   * 🔴 **URL で上書き中でもロックしない。**
   * ⚠ 上書き中であることは `title` で**知らせる**が、それは
   *   「押せない理由」ではなく「いま何が優先されているか」の説明である。
   */
  it('🔴 URL で上書き中でも押せる(ロックしない)', () => {
    /**
     * user 指摘 2026-08-08:「フラグ適用順と再起動を促す順序があるんだから、
     * 本質的にロック不要」── 上書き中でも保存し、効かせるために読み込み直す。
     * ⚠ ロックすると、アプリが自分で付けた URL を理由に操作を断る袋小路になる。
     */
    const r = new FlagsRenderer(region, new FlagStore(`?pkc-flag=${A.name}`));
    r.render();
    const box = region.querySelector<HTMLInputElement>(`[data-pkc-flag="${A.name}"]`)!;
    expect(box.checked, 'URL の値が映っていない').toBe(true);
    expect(box.disabled, 'ロックしている(不要なはず)').toBe(false);
    expect(box.title, '上書き中であることを知らせていない').not.toBe('');
  });

  /**
   * 🔴 **上書き中に切り替えたら、効かせるために読み込み直す。**
   * ⚠ 保存だけして黙っていると「押したのに変わらない」= 無言の操作拒否。
   */
  it('🔴 URL で上書き中に切り替えると、保存値で読み込み直す', () => {
    const seen: string[] = [];
    const r = new FlagsRenderer(
      region,
      new FlagStore(`?pkc-flag=${A.name}`),
      (u) => seen.push(u),
      () => `https://e/app/?pkc-flag=${A.name}`,
    );
    r.render();
    r.setFlag(A.name, false); // 手で打たれた ON を、保存で OFF にする
    expect(seen, '読み込み直していない(押しても効かない)').toHaveLength(1);
    // ⚠ 再起動の URL は保存値から組み直す ── 手で打った指定はここで落ちる
    expect(seen[0], '手で打った指定が残っている').not.toContain('pkc-flag');
  });

  /**
   * 🔴 **器を捨てない**(この repo が 3 度踏んだ罠)。
   * ⚠ 再描画のたびに node が変わると、binder は `root.contains` を通らない
   *   target を黙って捨てる = 押した瞬間に消えたボタンは効かない。
   */
  it('🔴 何度描き直しても、切替とボタンは同じ node', () => {
    const r = new FlagsRenderer(region, new FlagStore(''));
    r.render();
    const box = region.querySelector(`[data-pkc-flag="${A.name}"]`);
    const reset = region.querySelector('[data-pkc-action="reset-flags"]');
    expect(box).not.toBeNull();
    expect(reset).not.toBeNull();
    r.render();
    r.render();
    expect(region.querySelector(`[data-pkc-flag="${A.name}"]`), '切替が差し替わった').toBe(box);
    expect(region.querySelector('[data-pkc-action="reset-flags"]'), 'ボタンが差し替わった').toBe(
      reset,
    );
  });

  /**
   * ⚠ **畳まない**(user 指示「主要な導線を畳まない」)。
   * `docs-parity` は shell だけを見ているので、この面は自分で見る。
   */
  it('⚠ フラグの面は `<details>` で畳まれていない', () => {
    new FlagsRenderer(region, new FlagStore('')).render();
    expect(region.querySelectorAll('details')).toHaveLength(0);
  });
});

/**
 * 🔴 **起動前に要る flag は、パラメータ付きで読み込み直す**
 * (user 指示 2026-08-07「フラグ画面から再起動した際にパラメータありで再起動する」)。
 *
 * ⚠ 保存だけして黙っていると、user には「押したのに何も起きない」に見える ──
 * しかも次の起動で急に挙動が変わる。**その場で読み込み直す**のが約束である。
 */
const BOOT = defineFlag('test.pane.boot', {
  default: false,
  foldWhen: 'この test が消えるとき',
  summary: '起動時に決まる見本',
  needsRestart: true,
});

describe('起動前に要るフラグ', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('⚠ 「読み込み直します」と先に伝える', () => {
    new FlagsRenderer(region, new FlagStore('')).render();
    const notes = [...region.querySelectorAll('[data-pkc-field="flag-restart"]')].map(
      (e) => e.textContent ?? '',
    );
    expect(notes.some((t) => t.includes('読み込み直します')), '再起動の予告が無い').toBe(true);
  });

  it('🔴 切り替えると、パラメータ付きの URL で読み込み直す', () => {
    const seen: string[] = [];
    const r = new FlagsRenderer(
      region,
      new FlagStore(''),
      (url) => seen.push(url),
      () => 'https://example.com/app/',
    );
    r.render();
    r.setFlag(BOOT.name, true);
    expect(seen, '読み込み直していない').toHaveLength(1);
    expect(seen[0], 'パラメータが載っていない').toContain(`pkc-flag=${BOOT.name}`);
  });

  /**
   * ⚠ **起動後に効くものは読み込み直さない** ── 無用な再読込は、書きかけを
   * 失う恐れがあるうえ「なぜ今?」が分からない。
   */
  it('⚠ 起動後に効くフラグでは読み込み直さない', () => {
    const seen: string[] = [];
    const r = new FlagsRenderer(region, new FlagStore(''), (url) => seen.push(url), () => 'https://e/');
    r.render();
    r.setFlag(A.name, true); // needsRestart なし
    expect(seen, '要らない再読込をした').toHaveLength(0);
  });

  /**
   * 🔴 **他のクエリを消さない**(パーマリンクで開いている最中でも見失わない)。
   */
  it('🔴 再起動の URL が、他のクエリを保つ', () => {
    const store = new FlagStore('');
    store.set(BOOT.name, true);
    const url = store.restartUrl('https://example.com/app/?e=abc#h');
    expect(url, 'パーマリンクのクエリが消えた').toContain('e=abc');
    expect(url, 'flag が載っていない').toContain(`pkc-flag=${BOOT.name}`);
  });

  it('⚠ 既定へ戻したら、URL からも消える', () => {
    const store = new FlagStore('');
    store.set(BOOT.name, true);
    store.set(BOOT.name, false);
    expect(store.restartUrl('https://example.com/app/')).not.toContain('pkc-flag');
  });
});

/**
 * 🔴 **一度 ON にしたら二度と OFF にできない、を作らない**(2026-08-08 に実際に踏んだ)。
 *
 * 起動前に要る flag を ON にすると、**アプリ自身が** `?pkc-flag=…` を付けて
 * 読み込み直す。ところが画面は「URL に載っている = 手で上書きされている」と読んで
 * その行を `disabled` にしていた ── **アプリが自分の付けた URL を理由に操作を断る**。
 * 「すべて既定に戻す」も URL が残るので効かず、**完全な袋小路**だった。
 *
 * 🔑 食い違っているときだけが「外から手で上書きされた」である。
 */
describe('🔴 起動前フラグの往復(袋小路を作らない)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('🔴 ON にして再起動しても、その行はまだ押せる(OFF に戻せる)', () => {
    const s1 = new FlagStore('');
    s1.set(BOOT.name, true);
    const search = new URL(s1.restartUrl('https://e/app/')).search;
    // アプリ自身が付けた URL で起動し直した状態
    const s2 = new FlagStore(search);
    expect(s2.isOn(BOOT.name), '再起動後に効いていない').toBe(true);
    expect(
      s2.isFromUrl(BOOT.name),
      'アプリが自分の付けた URL を「手の上書き」と読んでいる(袋小路)',
    ).toBe(false);

    const r = new FlagsRenderer(region, s2, () => {}, () => 'https://e/app/' + search);
    r.render();
    expect(
      region.querySelector<HTMLInputElement>(`[data-pkc-flag="${BOOT.name}"]`)!.disabled,
      '再起動後に押せない(OFF に戻せない)',
    ).toBe(false);
  });

  it('🔴 OFF に戻すと、URL からもパラメータが消える', () => {
    const s1 = new FlagStore('');
    s1.set(BOOT.name, true);
    const search = new URL(s1.restartUrl('https://e/app/')).search;
    const s2 = new FlagStore(search);
    s2.set(BOOT.name, false);
    expect(s2.restartUrl('https://e/app/' + search), 'URL に残り続けている').not.toContain(
      'pkc-flag',
    );
  });

  it('🔴 「すべて既定に戻す」で、URL のパラメータごと消えて読み込み直す', () => {
    const s1 = new FlagStore('');
    s1.set(BOOT.name, true);
    const search = new URL(s1.restartUrl('https://e/app/')).search;
    const s2 = new FlagStore(search);
    const seen: string[] = [];
    const r = new FlagsRenderer(region, s2, (u) => seen.push(u), () => 'https://e/app/' + search);
    r.render();
    r.resetFlags();
    expect(seen, '読み込み直していない(URL が残る)').toHaveLength(1);
    expect(seen[0], 'URL にパラメータが残っている').not.toContain('pkc-flag');
  });

  /**
   * ⚠ **手で打った上書きは、今までどおり断る**(止めすぎていない)。
   * 保存値と食い違う URL = 外からの一時上書きである。
   */
  it('⚠ 手で打った上書きは「上書き中」と分かる(ただしロックはしない)', () => {
    const s = new FlagStore(`?pkc-flag=${BOOT.name}`); // 保存は空 = 既定 false と食い違う
    expect(s.isFromUrl(BOOT.name), '手の上書きを見逃している').toBe(true);
    const r = new FlagsRenderer(region, s, () => {}, () => 'https://e/');
    r.render();
    const box = region.querySelector<HTMLInputElement>(`[data-pkc-flag="${BOOT.name}"]`)!;
    expect(box.disabled, 'ロックしている(不要なはず)').toBe(false);
    expect(box.title, '上書き中であることを知らせていない').not.toBe('');
  });
});

/**
 * 🔴 **既定の store がアプリ共有の 1 個である**(2026-08-08、レビュー指摘で追加)。
 *
 * ⚠ **この test が無かったので、フラグ画面は実際に壊れていた。** 面が自前の
 * `new FlagStore()` を持っていたため、切り替えると **localStorage には書かれ、
 * 画面のチェックも動くのに、アプリが読む `appFlags` には届かなかった** ──
 * `editor.live` は `needsRestart` を持たないので再読込にも救われず、
 * 「押したのに何も変わらない」が出荷されるところだった。
 *
 * 🔑 お知らせ側には同型の pin が在った(`announce.test.ts` の「設定の既定の store が
 * アプリ共有の 1 個である」)── **フラグ側に書かなかったから、フラグ側だけ壊れた**。
 * CLAUDE.md「片側を直したら、対称の反対側を必ず疑う」。
 * ⚠ **既定引数の経路を通す**(store を手渡しすると、この欠陥は永久に見えない)。
 */
describe('🔴 フラグ画面とアプリが同じ store を見る', () => {
  it('🔴 切り替えると、アプリが読む appFlags に効く', () => {
    const host = document.createElement('div');
    document.body.append(host);
    // ⚠ store を渡さない = 実アプリと同じ経路
    const r = new FlagsRenderer(host, undefined, () => {}, () => 'https://e/');
    r.render();
    try {
      r.setFlag(A.name, true);
      expect(appFlags.isOn(A.name), '押しても効かない(面が別の store を持っている)').toBe(true);
      r.setFlag(A.name, false);
      expect(appFlags.isOn(A.name), '戻しても効かない').toBe(false);
    } finally {
      appFlags.reset();
    }
  });

  it('🔴 「すべて既定に戻す」も、アプリが読む側に効く', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const r = new FlagsRenderer(host, undefined, () => {}, () => 'https://e/');
    r.render();
    try {
      r.setFlag(A.name, true);
      expect(appFlags.isOn(A.name)).toBe(true);
      r.resetFlags();
      expect(appFlags.isOn(A.name), '既定へ戻していない').toBe(false);
    } finally {
      appFlags.reset();
    }
  });
});
