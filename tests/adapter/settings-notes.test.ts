/** @vitest-environment happy-dom */
/**
 * 🔴 **設定の説明は 1 行、詳しくは hover とマニュアルへ**
 * (#1017 §6.1 規則 3、#1038 段J で `settings.ts` 直下の全 24 段落へ適用(2026-10-01、#1172 で 1 段落足して 25、#1169 で 1 段落足して 26))。
 *
 * ## なぜ character cap で見るか
 *
 * happy-dom は CSS を計算しないので「実際に折り返しているか」は unit から見えない
 * (CLAUDE.md §4「観測点が放っておいても変わるなら…」の逆 ── ここは逆に、
 * 見えないものを見ようとしない)。だから ①ここは**速い代理指標**(文字数の上限)で
 * 押さえ、②**実際に折り返さないか**は実ブラウザ(`tests/smoke/system-toc.smoke.spec.ts`)
 * の visual parity で見る、の 2 段構成にする。
 *
 * ## 上限の出どころ(実測。2026-09-26)
 *
 * 実ビルドを 1280px の窓で開き、「システム」の note のうち最も狭い `dd` の幅は
 * **642px**、その `font-size: 11px` での全角 1 文字の描画幅(canvas
 * `measureText('あ')`)は **11px**。642 / 11 ≈ 58 文字 ── 半角が混じるぶん実際は
 * もっと入る。ここでは**安全側**に切って **55 文字**を上限にする。
 * ⚠ 上限を上げるだけの「通したいから緩める」はしない(CLAUDE.md「案が門を通らない
 * ときは、まず門ではなく案を疑う」)── 緩めるなら実測し直して justify を書き直す。
 */
import { describe, expect, it } from 'vitest';
import { SettingsRenderer } from '@adapter/ui/render/settings';
import { initialState } from '@adapter/state/app-state';
import type { AppState } from '@adapter/state/app-state';

/** 実測(2026-09-26、1280px 窓・font-size 11px)から出した安全側の上限。 */
const CHAR_CAP = 55;

/**
 * 🔴 **不可逆・データが消える警告はここへ流さない**(hover へ逃がさず、1 行では
 * 収まらなくても visible の note に残す ── ruling 6「不可逆は必ず言う」)。
 * ⚠ `data-pkc-region` で識別する(この note には固有の field 名が無い)。
 * この 1 件だけが既知の例外(等値 pin ── 増やすなら実測して justify を書く)。
 */
const KNOWN_MULTILINE_REGIONS: readonly string[] = ['settings-persist'];

/**
 * 🔴 **2 行まで(110 文字)許す既知の例外**(設計 doc §9 C18「何が起きるか分からない
 * と言われたら、その 1 件だけ 2 行を許し、上限の既知リストへ等値 pin」)。
 * ⚠ どちらも **1 行に縮めた 1 稿目が、過去に決めた「先に言う文」を落とした**ので戻したもの
 *   (全量の unit が捕まえた ── `settings-phone-links.test.ts` / `settings-paste-source.test.ts`)。
 * 🔑 識別は「その説明が属する設定の部品」で行う(説明の字では探さない ── 字を変えても外れない)。
 */
const TWO_LINE_CAP = CHAR_CAP * 2;
const KNOWN_TWO_LINE: readonly string[] = [
  '[data-pkc-field="phone-links"]',
  '[data-pkc-region="settings-paste-source"]',
];
const inTwoLine = (note: HTMLElement): boolean => {
  const dd = note.closest('dd');
  return KNOWN_TWO_LINE.some(
    (sel) => note.closest(sel) !== null || (dd !== null && dd.querySelector(sel) !== null),
  );
};

function render(state: AppState = initialState): HTMLElement {
  const host = document.createElement('div');
  new SettingsRenderer(host).render(state);
  return host;
}

/** `settings.ts` が直接持つ note だけを見る(keymap / office 一式の note は別モジュールの持ち物)。 */
function ownNotes(host: HTMLElement): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>('[data-pkc-field="settings-note"]')].filter(
    (el) =>
      el.closest('[data-pkc-region="settings-keymap"]') === null &&
      el.closest('[data-pkc-region="settings-office"]') === null,
  );
}

/** 空き容量の警告の字(`settings.ts` の `PERSIST_TEXT` と等値。変えるなら両方)。 */
const PERSIST_EXPECTED = {
  denied:
    '空き容量が足りなくなると、このブラウザがデータを消すことがあります。' +
    'ホーム画面(デスクトップ)に追加すると、消さない扱いになることがあります。' +
    'バックアップは左下の「バックアップ」から取れます。',
  unsupported:
    'このブラウザは、消さない扱いに対応していません。' +
    '空き容量が足りなくなると、データが消えることがあります。' +
    'バックアップを定期的に取ってください(左下の「バックアップ」から取れます)。',
} as const;

describe('設定の説明は 1 行(#1017 §6.1 規則 3、#1038 段J)', () => {
  it('🔴 空振り防止: settings.ts 直下の note はちょうど 35 段落(#674 の音源分離の節 + #1038 段J の 24 + #1172 の「検索した語の記録」+ #1169 の本文の日付 + #772 の音声認識 + #1407 のブラウザの AI + 埋め込み先のページ + #1087 のメッセージの書き出しの約束 + #1645 の色を付けたタグの一覧)', () => {
    const notes = ownNotes(render());
    // ⚠ 2026-10-01(#1169): 25 → 26。本文の `@日付` の設定の説明を 1 つ足した(1 行に収まる)
    // ⚠ 2026-10-02(#772 段②): 26 → 27。音声認識の節の説明を 1 つ足した(33 字で 1 行に収まる。
    //   詳しい説明は hover へ ── Office 一式の節と違って、あちらの除外には入れず**上限の検査にも掛ける**)
    // ⚠ 2026-10-07(#1407 段①): 27 → 28。「ブラウザの AI に許したこと」の説明を 1 つ足した(1 文で 1 行に収まる)
    // ⚠ 2026-10-11(#1407): 28 → 29。「埋め込み先のページの AI を許すページ」の説明を 1 つ足した(35 字で 1 行に収まる)
    // ⚠ 2026-10-13(#1087): 29 → 30。メッセージの書き出しボタンの下に「中身・題名・添付名は書き込まれません」を足した(45 字で 1 行に収まる)
    // ⚠ 2026-10-17(#1645): 30 → 31。「色を付けたタグ」の一覧の説明を 1 つ足した(1 行に収まる)
    // ⚠ 2026-10-29(#674 / #949): 33 → 34。「音源分離」の節の説明を 1 つ足した(1 行に収まる)
    // ⚠ 2026-10-17(#952 B2・B3): 31 → 33。「音量をそろえる」「頭の中で鳴る感じを和らげる」の説明を 1 つずつ足した(どちらも 1 行に収まる)
    // ⚠ 2026-11-20(#1985 項目 3): 34 → 35。「画面録画にマイクも混ぜる」の説明を 1 つ足した(1 行に収まる)
    // ⚠ 2026-11-20(#1982 段 4): 35 → 37。「アクセントの色」「字体」の説明を 1 つずつ足した(どちらも 1 行)
    // ⚠ 2026-11-21(#2000 段 2): 37 → 40。「端末間の同期」の説明を 3 つ足した(どれも 1 行)
    // ⚠ 2026-11-21(#2000 段 2 レビュー): 40 → 41。競合の直し方・オフの間の削除の説明を足して 4 つにした
    // ⚠ 2026-11-21(#2000 段 3): 41 → 45。「同期フォルダ」の説明を 4 つ足した(置く物・運ぶ物・いつ同期するか・使えるブラウザ)
    // ⚠ 2026-11-22(#2000 段 4a-4): 45 → 48。「S3 互換の保管先」の説明を 3 つ足した(仕組み・認証情報の置き場・使える保管先。どれも 1 行)
    // ⚠ 2026-11-24(#2000 段 4b-B): 48 → 50。「S3 互換の保管先」と「同期フォルダ」に、暗号化の説明を 1 つずつ足した(どちらも 1 行)
    // ⚠ 2026-11-26(#2066 段 5-B): 50 → 51。「同期の範囲」(選択同期)の注記を 1 つ足した(1 行。外しても相手から消えない・届いた新しいノートは対象に加わる)
    // ⚠ 2026-11-26(v4.0 Phase 1 / PR-03): 51 → 52。「印刷レイアウト表示」の注記を 1 つ足した(ノートごとのページ設定は情報ペインで、の 1 行)
    // ⚠ 2026-11-27(#2090 ②): 52 → 54。「添付 HTML ウィジェットの追加権限」の注記を 2 つ足した(一覧の説明・隔離は維持されることの 2 文を 1 行ずつ)
    // ⚠ 2026-12-01(#2119): 54 → 57。「許可」の見出しの下の 1 行と、「ブラウザの AI(WebMCP)」の何のことか・既定オフの 2 行を足した(どれも 1 行)
    // ⚠ 2026-12-02(#2146 段 2): 57 → 61。「WebDAV の保管先」の説明を 4 つ足した(仕組み・認証情報の置き場・暗号化・使えるサーバー。どれも 1 行)
    // ⚠ 2026-12-02(#2119 C): 61 → 62。「同期の相手」の説明を 1 つ足した(確認する相手の変更は件数を見てから反映する。1 行)
    // ⚠ 2026-12-03(#2152): 62 → 63。「同期に含める添付の上限」の説明を 1 つ足した(上限を超えた添付は別に渡す。1 行)
    // ⚠ 2026-12-03(#2159 §5): 63 → 64。「端末間の同期」に、オフの間だけ出す予告(オンにすると使える物)を 1 つ足した(1 行)
    // ⚠ 2026-12-04(#2160 段 2): 64 → 71。「AI ピア連携」の節を足した ── 節の説明 3 つ・共有範囲の選び方 1 つ・置き場 3 つ(同期フォルダ・WebDAV・S3 互換)に 1 つずつ(どれも 1 行)
    expect(notes).toHaveLength(71);
  });

  it('① 既知の例外(このアプリのデータ)以外は、実測の上限(55 文字)に収まる', () => {
    const host = render();
    const notes = ownNotes(host);
    let checked = 0;
    for (const note of notes) {
      if (KNOWN_MULTILINE_REGIONS.some((r) => note.closest(`[data-pkc-region="${r}"]`))) continue;
      checked += 1;
      const cap = inTwoLine(note) ? TWO_LINE_CAP : CHAR_CAP;
      expect(
        (note.textContent ?? '').length,
        `${cap === CHAR_CAP ? '1' : '2'} 行に収まらない(${(note.textContent ?? '').slice(0, 20)}…)`,
      ).toBeLessThanOrEqual(cap);
    }
    // ⚠ 空振り防止 ── 例外を除いた行が 1 つも無ければ、この検査は何も見ていない
    expect(checked, '例外だけで全部除かれた(空振り)').toBeGreaterThan(15);
  });

  it('② 既知の例外(このアプリのデータ)は、不可逆・データが消える警告を落とさない', () => {
    for (const state of (['denied', 'unsupported'] as const)) {
      const host = render({ ...initialState, persistState: state });
      const note = host
        .querySelector('[data-pkc-region="settings-persist"]')!
        .querySelector('[data-pkc-field="settings-note"]')!;
      /**
       * ⚠ 等値 pin ── 警告を 1 バイトも削らない(ruling 6)。
       * ⚠ 期待値は**字で書く**(`PERSIST_TEXT` を import しない)── 文言の表を export すると
       *   別の面が同じ文を出せてしまう(`persist-notice.test.ts`「export されていない」、#347)。
       */
      expect(note.textContent).toBe(PERSIST_EXPECTED[state]);
      expect((note.textContent ?? '').length).toBeGreaterThan(CHAR_CAP);
    }
  });

  it('🔴 2 行まで許した説明は、ちょうど 2 つで、どちらも 1 行の上限を超えている(例外を空で持たない)', () => {
    const notes = ownNotes(render()).filter(inTwoLine);
    expect(notes, '2 行の例外が指す説明の数が変わった').toHaveLength(KNOWN_TWO_LINE.length);
    for (const n of notes) expect((n.textContent ?? '').length).toBeGreaterThan(CHAR_CAP);
  });

  it('🔑 検算: 例外リストは実在する region を指している(架空の例外を書かない)', () => {
    const host = render({ ...initialState, persistState: 'denied' });
    for (const region of KNOWN_MULTILINE_REGIONS) {
      expect(
        host.querySelector(`[data-pkc-region="${region}"]`),
        `例外に挙げた region "${region}" が画面に無い`,
      ).not.toBeNull();
    }
  });
});
