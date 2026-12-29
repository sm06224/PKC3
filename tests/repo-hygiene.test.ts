/**
 * リポジトリ衛生 ── **人の注意力に頼らない**ための機械的な歯止め。
 *
 * 🔴 「制御文字を正規表現に直書きしない」と注意書きしている当の file で、
 * 生バイトの DEL を 3 回埋めた(その都度 grep では見えず、書いた本人も
 * 気づかなかった)。注意書きは 3 回とも効かなかったので、test にする。
 */
import { describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { codeOnly as stripComments } from './helpers/code-only';
// ⚠ 配色の正本(#718)── `index.html` の inline script が持つ写しを突き合わせる
import { THEMES, THEME_STORAGE_KEY, initialTheme, resolveTheme } from '../src/adapter/ui/render/theme';
import { ACCENTS } from '../src/features/appearance-choice';
import { ACCENT_STORAGE_KEY } from '../src/adapter/ui/render/appearance-choice';
import { readReducerSource } from './helpers/reducer-source';

/**
 * 追跡対象のテキスト file を集める(生成物・依存は見ない)。
 *
 * ⚠ **追跡されない使い捨て(`zz` 始まり)は見ない** ── `.gitignore` が
 * それを無視すると決めているのに、この検査だけが拾っていた。
 * 計測用の probe(乱数 fixture を持つ)を置いた瞬間に**無関係な赤**が出て、
 * 「衛生の赤」が日常になると本物の赤が埋もれる。⚠ 無視の綴りは 1 か所に寄せる
 * ことができない(`.gitignore` は機械可読でない)ので、**同じ綴り**を使う
 */
function textFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    if (name.startsWith('zz') || name.startsWith('tmp-review-')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) textFiles(full, out);
    else if (/\.(ts|tsx|js|mjs|json|md|css|html|yml|yaml)$/.test(name)) out.push(full);
  }
  return out;
}

describe('Office の起動引数', () => {
  /**
   * 🔴 **LO を起こす面は 1 つではない**(#158)。翻訳を一式へ詰めても、
   * `--language=ja` を渡す面が 1 つでも欠けると、そこだけ英語で開く。
   *
   * ⚠ **既知の 5 面を列挙する形にしない。** 6 つめが足された瞬間に、
   * 「主要な経路で効いているから大丈夫」で出荷される ── CLAUDE.md §7
   * 「同じ値を複数の経路へ渡すものは、経路ごとに pin する」の実体。
   * 🔑 **`callMain` を原文から数え上げ、数えた数だけ見る。**
   */
  it('🔴 callMain を呼ぶ面は、全部 --language=ja を渡している(#158)', () => {
    const sites: { file: string; line: number; text: string }[] = [];
    for (const f of [...textFiles('src'), ...textFiles('build'), ...textFiles('public')]) {
      const lines = readFileSync(f, 'utf-8').split('\n');
      lines.forEach((text, i) => {
        if (/\.callMain\(/.test(text)) sites.push({ file: f, line: i + 1, text });
      });
    }
    // ⚠ 空振り防止 ── 0 件なら「全部通っている」ではなく「1 つも見ていない」
    expect(sites.length, 'callMain が 1 件も見つからない = 何も検めていない').toBeGreaterThanOrEqual(
      5,
    );

    const bad: string[] = [];
    for (const s of sites) {
      // 引数がその行に在る形(`callMain(['…'])`)と、変数越しの形の両方を許す。
      // 🔴 変数越しは「file のどこかに ja」では**緩すぎる**(レビュー指摘 E)──
      //    コメントに書いてあるだけでも通り、args を組み直す refactor が生き延びる。
      //    見るのは **args の代入行そのもの**(コメント行は先に落とす)。
      const inline = /--language=ja/.test(s.text);
      const code = readFileSync(s.file, 'utf-8')
        .split('\n')
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join('\n');
      // ⚠ 宣言が ja でも、callMain までに**再代入**されたら意味が無い(変異試験で
      //    実際に生き延びた形)── 素の `args = …` を ja 以外へ張る行が無いことまで見る
      const decl = /(?:var|const|let)\s+args\s*=\s*\[\s*'--language=ja'/.test(code);
      const reassigned = /^\s*args\s*=\s*(?!\[\s*'--language=ja')/m.test(code);
      const viaVar = /callMain\(\s*args\s*\)/.test(s.text) ? decl && !reassigned : false;
      if (!inline && !viaVar) bad.push(`${s.file}:${s.line}`);
    }
    expect(bad, `--language=ja を渡していない面が在る:\n${bad.join('\n')}`).toEqual([]);
  });

  /**
   * ⚠ **LO を起こす面は callMain だけではない**(レビュー指摘 F)── probe 群は
   * `qt_soffice.html`(上流の素の page)を直接開くので、上の数え上げに入らない。
   * それらは**英語 UI で起動する**。I/O の機構(crash / focus / 当たり判定)を測る
   * 面なので言語非依存として許すが、🔑 **既知リストの等値 pin** にする ──
   * 新しい面が増えたら、ここで「ja を渡すか、理由を書いてこの表に載せるか」を
   * 選ばせる(黙って英語の面が増えない)。
   *
   * ⚠ **この検査は file 全体を見る ── 注釈の中の言及でも当たる**(2026-08-23 に踏んだ)。
   *   `host.html` に「実物で確かめたのは `qt_soffice.html` を直に配信する probe だ」と
   *   **注記を書いただけ**で、その file が「直接開く面」として数えられた。
   * 🔑 **`codeOnly` で剥ぐのが素直に見えるが、それをやると既知 6 件のうち 2 件が消える**
   *   ── つまり `office-pack-acquire.ts` と `office-real-path-probe.mjs` は
   *   **元から注釈で満たされていた**。剥ぐと**表の意味が変わる**ので、既存の判断を
   *   勝手に覆さず、**書く側が字面を避ける**ことにした(この注記自身も
   *   `qt_soffice` と `.html` を離して書いてある)。
   * ⚠ ここを厳しくするなら、表の 6 件を「**実際に開く**」だけへ絞り直すのが筋である
   *   ── それは user の裁定案件。
   */
  it('⚠ qt_soffice.html を直接開く面は、既知リストと一致する(#158)', () => {
    const KNOWN_ENGLISH_BOOT = [
      'build/office-wasm/boot-probe.mjs', // 起動可否だけを見る(言語非依存)
      'build/office-wasm/dialog-crash-probe.mjs', // ダイアログの停止を測る(同上)
      'build/office-wasm/ime-probe.mjs', // IME の配管の有無を測る(同上)
      'build/office-wasm/io-layer-probe.mjs', // event 登録の層を解剖する(同上)
      'build/office-wasm/office-real-path-probe.mjs', // 実 user 経路(host 経由 = ja 済み)+ 対照で直も開く
      'src/adapter/platform/office/office-pack-acquire.ts', // 一式の file 名として言及するだけ(起動しない)
    ].sort();
    const found: string[] = [];
    for (const f of [...textFiles('src'), ...textFiles('build'), ...textFiles('public')]) {
      if (readFileSync(f, 'utf-8').includes('qt_soffice.html')) found.push(f);
    }
    // office-real-path-probe は io-layer 経由なので qt_soffice.html の字面を持つ場合のみ載る
    expect(found.sort(), 'qt_soffice.html を開く面が増減した ── ja を渡すか、理由つきで表へ').toEqual(
      KNOWN_ENGLISH_BOOT,
    );
  });
});

describe('リポジトリ衛生', () => {
  it('🔴 ソースに制御文字の生バイトが無い(タブ・改行を除く)', () => {
    const offenders: string[] = [];
    for (const f of [
      ...textFiles('src'),
      ...textFiles('tests'),
      ...textFiles('docs'),
      ...textFiles('scripts'), // CI の検品 script も同じ規律で縛る(P7 段①)
      ...textFiles('build'), // ビルド script も同じ規律で縛る(P7 段④)
      'CLAUDE.md',
      'README.md',
    ]) {
      let text: string;
      try {
        text = readFileSync(f, 'utf-8');
      } catch {
        continue;
      }
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        // \n(0x0a) / \t(0x09) だけ許す。\r は CRLF fixture が持つので許す
        if ((c < 0x20 && c !== 0x0a && c !== 0x09 && c !== 0x0d) || c === 0x7f) {
          offenders.push(`${f}:${i} = U+${c.toString(16).padStart(4, '0')}`);
          break;
        }
      }
    }
    // ⚠ 期待は**空配列**。file 名まで出す(「どこか」では直せない)
    expect(offenders).toEqual([]);
  });

  /**
   * 🔴 **見えない字の生バイトも止める**(2026-09-05、#708 段①の実装で踏んだ)。
   *
   * ⚠ 上の検査は **`U+0000`〜`U+001F` と `U+007F`** しか見ない ── ところが
   *   編集ツールは `'\uFEFF'` と書いたつもりで**生バイト(EF BB BF)を埋める**ことがあり、
   *   **U+FEFF は制御文字の範囲外**なので素通りした(`od -c` で見るまで気づけない)。
   * 🔑 だから**見えない字**を名指しで足す ── どれも「あるのに見えない」ので、
   *   混ざると**次に触る人が消したことに気づけない**(CLAUDE.md §9 の見えない字版)。
   *
   * | 字 | なぜ危ないか |
   * |---|---|
   * | `U+FEFF` | BOM / 幅ゼロの非改行空白。file の頭に付くと JSON の parse まで壊す |
   * | `U+200B`〜`U+200D` | 幅ゼロ。識別子や文字列の中で**目に見えない差**を作る |
   * | `U+2060` | 単語結合子(幅ゼロ) |
   * | `U+00A0` | 改行しない空白。**普通の空白に見える**のに一致しない |
   *
   * ⚠ **`docs` は見ない** ── 散文には非改行空白を意図して置くことがありうるし、
   *   壊れるのはコードのほうである(範囲を広げすぎると「衛生の赤」が日常になる)。
   */
  it('🔴 ソースに見えない字の生バイトが無い(BOM / 幅ゼロ / 非改行空白)', () => {
    /** 名前つきで持つ ── 落ちたときに「何の字か」が読める。 */
    const INVISIBLE: readonly [number, string][] = [
      [0xfeff, 'BOM / 幅ゼロの非改行空白'],
      [0x200b, '幅ゼロ空白'],
      [0x200c, '幅ゼロ非結合子'],
      [0x200d, '幅ゼロ結合子'],
      [0x2060, '単語結合子'],
      [0x00a0, '改行しない空白'],
    ];
    const named = new Map(INVISIBLE);
    const offenders: string[] = [];
    for (const f of [
      ...textFiles('src'),
      ...textFiles('tests'),
      ...textFiles('scripts'),
      ...textFiles('build'),
    ]) {
      let text: string;
      try {
        text = readFileSync(f, 'utf-8');
      } catch {
        continue;
      }
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        const why = named.get(c);
        if (why === undefined) continue;
        const line = text.slice(0, i).split('\n').length;
        offenders.push(`${f}:${line} = U+${c.toString(16).toUpperCase()}(${why})`);
        break;
      }
    }
    /**
     * ⚠ **書けるのは escape だけ**(`'\uFEFF'`)── 生で置くと、次に触る人には
     *   何も見えない。落ちたら `od -c <file> | grep -n 357\ 273\ 277` で位置が出る。
     */
    expect(offenders).toEqual([]);
  });

  /**
   * 🔴 **`data-pkc-action` を書いたのに受け手が無い = 無言の dead click**
   * (2026-08-08、P11 で 3 つ足したときに機械化した)。
   *
   * binder は `ACTIONS[action]` が無ければ**黙って return する** ── 押しても
   * 何も起きず、エラーも出ない。この repo が繰り返し踏んできた形
   * (2026-08-07「保存直後の編集が無言の dead click になっていた」)なので、
   * 人の注意力ではなく機械で止める。
   *
   * ⚠ 逆向き(受け手は在るが誰も書かない)は**見ない** ── 面を作る前に受け手を
   *   置く順序(「実体を作ってから導線を書く」)を禁じてしまう。
   *
   * - ⚠ **その逆向きが 1 度実害を出した**(2026-08-23、記録として残す)。
   *   #292 段⑤ で**中央のカレンダーを落としたとき**、`calendar-set-date` の
   *   ハンドラと `BODY_WRITE_ACTIONS` の登録が**そのまま残った** ──
   *   属性を書き出す場所は `src` に 0 件になっていたのに、**tsc も lint も
   *   この検査も鳴らなかった**(表の要素としては使われているため)。
   *   実地調査で見つかるまで残り、⚠ 次に読む人が「日付付けはここ」と読むと
   *   **存在しない面を追う**ところだった。
   *   🔑 上の理由(開発途中の順序を禁じない)は**いまも正しい**ので、検査は
   *   足していない ── ⚠ ただし **`KNOWN_DEAD` と同じ等値 pin にすれば
   *   両立しうる**(開発途中は名前を 1 行足す)。**入れるかは user の裁定**
   *   (既存の判断を覆す提案になるため)。
   */
  it('🔴 画面に書いた data-pkc-action に、受け手が全部いる', () => {
    const binder = readFileSync('src/adapter/ui/actions/binder.ts', 'utf-8');
    /**
     * ⚠ **`ACTIONS` から下だけを見る**(file 全体を `includes` で見ない)── 説明文に
     *   名前が在るだけで満たされてしまう(CLAUDE.md「ガードは代替物で満たせない条件に」)。
     *
     * 🔴 **注釈の訂正**(2026-08-29、#582 の全数調査で判明)。ここは 1 稿目に
     *   「**`ACTIONS` の表だけを見る**」と書いてあったが、**事実と違った** ──
     *   `slice` は **file の末尾まで**取るので、表の**下**に在る別の表
     *   (`SHORTCUT_BUTTON` / `FORMAT_OF` の **19 種**:`format-bold` `open-settings`
     *   `toggle-sidebar` ほか)も一緒に入る。
     * 🔑 **そして、入っていて正しい** ── それらも「押されたら何かが起きる」受け手だからで、
     *   narrow すると `format-bold` などが「受け手がいない」と**偽陽性**になる。
     * ⚠ つまり 1 稿目は**結果は正しく、理由が間違っていた**。理由を直しておかないと、
     *   次に読む人が「表だけのはずなのに 197 種ある」で 30 分溶かす(実際に溶かした)。
     * 🔑 **表の中だけ**を数えたいときは `scripts/action-outlets.mjs` の `receivers()`
     *   (中括弧で終端を決める)を使うこと ── そちらは **183 種**を返す。
     */
    const table = binder.slice(binder.indexOf('const ACTIONS: Record<string, ActionHandler> = {'));
    const handlers = new Set([...table.matchAll(/^\s{2}'([a-z0-9-]+)':/gm)].map((m) => m[1]!));
    expect(handlers.size, '受け手の表を読めていない(空振り)').toBeGreaterThan(20);

    /**
     * ⚠ **書き方は 2 通りある**(`setAttribute` と HTML 属性)。
     * 🔴 **形ごとに guard を持つ**(2026-08-08、変異試験の指摘)── 合算の
     * 「20 件以上」だけだと、**HTML 属性形の正規表現が壊れても気づかない**
     * (合算は `setAttribute` 形だけで満たされる)。実際、その変異は
     * `KNOWN_DEAD` の等値 pin に**たまたま**救われていただけで、3 件を直した
     * 瞬間に守り手を失うところだった。
     */
    const bySetAttr = new Set<string>();
    const byHtmlAttr = new Set<string>();
    for (const f of textFiles('src')) {
      const text = readFileSync(f, 'utf-8');
      // ⚠ **属性を実際に付けている所**を拾う(散文の中の語を拾わない)
      for (const m of text.matchAll(/'data-pkc-action',\s*'([a-z0-9-]+)'/g)) bySetAttr.add(m[1]!);
      for (const m of text.matchAll(/data-pkc-action="([a-z0-9-]+)"/g)) byHtmlAttr.add(m[1]!);
    }
    expect(bySetAttr.size, 'setAttribute 形を読めていない(空振り)').toBeGreaterThan(20);
    expect(byHtmlAttr.size, 'HTML 属性形を読めていない(空振り)').toBeGreaterThan(0);
    const written = new Set([...bySetAttr, ...byHtmlAttr]);

    /**
     * 🔴 **見つかった実害**(2026-08-08、この検査を書いた初回)。
     *
     * markdown が `[題名](entry:<lid>)` / `pkc://…/asset/<key>` / `@card:` に
     * `data-pkc-action` を焼いているのに、**PKC3 の binder に受け手が無かった** ──
     * つまり本文のリンクを押しても**無言で何も起きない**。焼く側のコメントは
     * PKC2 の `action-binder` を指しており、記法だけ移植して受け手を置き忘れた形。
     *
     * ✅ **`navigate-entry-ref` と `navigate-card-ref` は戻した**(2026-08-08)。
     *
     * 🔴 **`navigate-asset-ref` は「焼かない」ことで解いた**(2026-08-08、Issue #100 段①)。
     *
     * 段①で cid が届くようになり、条件だけ見れば `pkc://<自分>/asset/<key>` は
     * この action で焼ける。⚠ **だが受け手は無い**(② key→lid の逆引きが未着手)ので、
     * 焼くと `<a href>` の既定を止める #97 の配線に当たり、**押しても黙る** ──
     * #98 で 4 面ぶん潰したばかりの**無言の dead click を新設する**ことになる。
     * 🔑 だから `markdown-render.ts` の同一コンテナ枝を **`kind === 'entry'` に限った**。
     *   添付の携帯参照は今までどおり札(`pkc-portable-reference-placeholder`)で出る ──
     *   container / target が title に読めるので、**黙るリンクより情報が多い**。
     * ⚠ **これは「直した」ではなく「退行させなかった」である。** 段②(逆引きの口)が
     *   入ったら枝を戻し、この配列に戻す必要は無い(受け手ができるので dead でなくなる)。
     * ⚠ 逆引きに `scanAssetRefs` を流用しない(判定の向きが逆 ── 別ノートへ飛ぶ)。
     *
     * ⚠ **等値で pin する**(「既知は無視」の可変リストにしない)── 直したら
     *   ここから消さないと落ちるし、新しい dead click が増えても落ちる。
     */
    const KNOWN_DEAD: string[] = [];
    const dead = [...written].filter((a) => !handlers.has(a)).sort();
    expect(dead, `受け手のいない action がある(押しても無言で何も起きない)`).toEqual(KNOWN_DEAD);
  });
});

/**
 * 🔴 **閲覧 HTML のテンプレート文字列にバッククォートを書かない**(2026-08-15)。
 *
 * `pkc3-html.ts` の `viewer()` は**巨大な template literal 1 本**で、そこに
 * バッククォートを 1 つ書くと**その場で閉じて**、遠くの行が構文エラーになる。
 * ⚠ file の中に注意書きが在るのに **6 度踏んだ**(直近は 2026-08-15、注記に
 * 書いた `calc(...)` の囲みで)。tsc は止めてくれるが、出るのは
 * 「This expression is not callable」という**原因と無関係な message** で、
 * 毎回 1〜2 往復を捨てる。
 * 🔑 **文言を 7 か所目にせず、機械に名指しさせる**(CLAUDE.md の型)。
 */
describe('閲覧 HTML のテンプレート文字列', () => {
  it('🔴 viewer() の template literal の中にバッククォートが無い', () => {
    const src = readFileSync('src/features/export/pkc3-html.ts', 'utf-8').split('\n');
    const start = src.findIndex((l) => l.trimEnd().endsWith('return `'));
    expect(start, '前提: viewer() の template literal を見つけられていない').toBeGreaterThan(0);
    // 閉じは行頭が `</script>`; の行(この 1 本しか無い)
    const end = src.findIndex((l, i) => i > start && l.includes('</script>`;'));
    expect(end, '前提: template literal の閉じを見つけられていない').toBeGreaterThan(start);
    const bad = src
      .slice(start + 1, end)
      .map((l, i) => ({ line: start + 2 + i, l }))
      .filter((x) => x.l.includes('`'));
    expect(
      bad.map((x) => `${x.line}: ${x.l.trim().slice(0, 60)}`),
      'template literal の中にバッククォートがある(その場で閉じて build が壊れる)',
    ).toEqual([]);
  });
});

/**
 * 🔒 **文書を受け取る probe は、撮影の口を「渡さない」形にする**(#220-2)。
 *
 * user 指示(機密資料の取り扱い 6、2026-08-15。不可侵):
 * 「**スクショを撮ってよいのは自作の file を開いたときだけ。** 同じハーネスで機密資料を
 * 扱う日は、撮影の口を**呼ばない**のではなく**渡さない**(引数を与えなければ撮れない
 * 形にする)」。
 *
 * ⚠ **消すのではなく門にした**理由: 版面の絵は、この harness で唯一生きている
 * 「一手が届いたか」の観測点である(題名は死んでいる / 打っても FS は動かない /
 * 窓の枚数も動かない)。消すと 2026-08-13 の失敗 ──「差が無い」を「actuate して
 * いない」と区別できず、**存在しない結論**を書きかけた ── へ戻る。
 * 🔑 だから既定 OFF の env 門にし、**それが在ることを機械で守る**。
 */
describe('🔒 文書を扱う probe の撮影の口', () => {
  /**
   * **等値 pin の既知リスト**(CLAUDE.md「等値 pin の既知リストは良く効く ──
   * 直したら消さないと落ちるので忘れられない」)。文書を引数に取る probe を足したら、
   * ここへ足す。⚠ 足さないと下の「全数」検査が落ちる。
   */
  const DOC_PROBES = [
    'build/office-wasm/autorecovery-probe.mjs',
    'build/office-wasm/open-doc-probe.mjs',
    'build/office-wasm/save-existing-probe.mjs',
  ];

  /** コメント行を落とした「実行する行」だけ返す(§1 で 5 回踏んだ型)。 */
  const codeLines = (rel: string): string[] =>
    readFileSync(rel, 'utf-8')
      .split('\n')
      .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l));

  it('🔴 一覧が全数である(user の文書を読む probe を取りこぼしていない)', () => {
    /**
     * 判定は「**引数から来た path の bytes を読んでいるか**」で採る。
     * ⚠ `process.argv[3]` だけを見ると、出力先(`OUT`)に使っている probe が
     * 12 件並んで全数検査にならない ── **user の文書に触るか**が争点である。
     */
    const found = readdirSync('build/office-wasm')
      .filter((f) => f.endsWith('.mjs'))
      .filter((f) => {
        const lines = codeLines(join('build/office-wasm', f));
        const fromArgv = new Set(
          lines
            .flatMap((l) => [...l.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*[^;]*process\.argv\[3\]/g)])
            .map((m) => m[1]!),
        );
        return lines.some((l) => [...fromArgv].some((n) => new RegExp(`readFile\\(\\s*${n}\\b`).test(l)));
      })
      .map((f) => join('build/office-wasm', f))
      .sort();
    // 空振り防止 ── 1 件も見つからない形で「全部見た」と言わない
    expect(found.length, 'user の文書を読む probe を 1 つも見つけられていない').toBeGreaterThan(0);
    expect(found).toEqual(DOC_PROBES);
  });

  it('🔴 撮影は env の門の下にある(引数を与えなければ撮れない)', () => {
    let shots = 0;
    for (const rel of DOC_PROBES) {
      const lines = codeLines(rel);
      // その file の中で **env から作った名前**(門になりうるもの)
      const gates = new Set(
        lines
          .flatMap((l) => [...l.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*[^;]*process\.env\./g)])
          .map((m) => m[1]!),
      );
      const shotLines = lines.filter((l) => l.includes('page.screenshot'));
      for (const l of shotLines) {
        shots += 1;
        const gated = l.includes('process.env.') || [...gates].some((g) => l.includes(g));
        expect(gated, `${rel}: 門の無い撮影がある ── ${l.trim().slice(0, 80)}`).toBe(true);
      }
    }
    // 空振り防止 ── 撮影の行が 1 つも無いなら、この検査は何も守っていない
    expect(shots, '撮影の行が 1 つも無い ── 検査が空振りしている').toBeGreaterThan(0);
  });

  it('🔴 使い終わった profile を消している(痕跡を残さない)', () => {
    for (const rel of DOC_PROBES) {
      const code = codeLines(rel).join('\n');
      expect(code, `${rel}: persistent profile を作っているのに消していない`).toMatch(
        /rm\(\s*(PROFILE|profile)\s*,/,
      );
    }
  });
});

/**
 * 🔴 **計器が「全文 textarea」を掴むなら、腕を宣言してから掴む**(#223)。
 *
 * #172(2026-08-14)で**既定の編集面がライブ 1 面**になり、`editor-body` は設定
 * `split` のときしか出ない。⚠ bench 4 本はそれを知らずに掴み続け、**既定では
 * timeout / `null` で死ぬ**状態が 3 日間気づかれなかった(CI で走らないので、
 * こちらの計器は 1 つも鳴らない)。
 *
 * 🔑 だから「`editor-body` を掴む file は、**腕の切替**(`pkc3.editor-mode` /
 * `editor-arm.mjs`)も持っている」ことを機械で守る。⚠ 掴むこと自体は禁じない ──
 * split を測る計器は正しく掴む(禁じると `--arm=split` が書けなくなる)。
 */
describe('計器の編集面(#223)', () => {
  const FIELD = 'data-pkc-field="editor-body"';
  /** 腕を宣言していると認める印(どれか 1 つで足りる)。 */
  const ARM_MARKS = ['pkc3.editor-mode', 'editor-arm.mjs', 'useSplitEditor'];

  it('🔴 全文 textarea を掴む計器は、腕の切替も持っている', () => {
    const files = [
      ...readdirSync('tests/bench').map((f) => join('tests/bench', f)),
      ...readdirSync('tests/probe').map((f) => join('tests/probe', f)),
    ].filter((f) => /\.(mjs|ts)$/.test(f));
    // 空振り防止 ── 走査できていない形で「全部見た」と言わない
    expect(files.length, '計器を 1 つも見つけられていない').toBeGreaterThan(5);
    const grabbers = files.filter((f) => readFileSync(f, 'utf-8').includes(FIELD));
    // 空振り防止 ── 掴む file が 0 件なら、この検査は何も守っていない
    expect(grabbers.length, `${FIELD} を掴む計器が 1 つも無い`).toBeGreaterThan(0);
    const offenders = grabbers.filter((f) => {
      const text = readFileSync(f, 'utf-8');
      return !ARM_MARKS.some((m) => text.includes(m));
    });
    expect(offenders, '腕を宣言せずに全文 textarea を掴んでいる(既定 live では無い)').toEqual(
      [],
    );
  });
});

/**
 * 🔴 **画面に出す文字列に markdown の記法を書かない**(2026-08-18 に実際に踏んだ)。
 *
 * 設定の説明文を `textContent` に代入しているのに `**読む**` と書いたので、
 * **アスタリスクがそのまま画面に出ていた**。⚠ PKC2 が同じ失敗をしており、
 * `src/features/notice/notice-log.ts` の冒頭が「`textContent` で描くのに本文が
 * `**強調**` で書かれ、アスタリスクが見えていた」と**戒めている当のもの**である
 * (お知らせ側には既に検査が在り、設定側に無かった)。
 *
 * ⚠ **範囲を絞る** ── src 全体で `**` を禁じると、コメントの強調が全部落ちる。
 * 見るのは「**`textContent` に代入している文字列リテラル**」だけ。
 */
describe('画面の文字列に記法を書かない(2026-08-18)', () => {
  const UI_FILES = readdirSync('src/adapter/ui/render')
    .filter((f) => f.endsWith('.ts'))
    .map((f) => join('src/adapter/ui/render', f));

  it('🔴 textContent に代入する文字列に markdown の強調が無い', () => {
    // 空振り防止 ── 走査対象が 0 件 / 代入が 1 件も見つからない形で緑にしない
    expect(UI_FILES.length, '面の file を 1 つも見ていない').toBeGreaterThan(10);
    const offenders: string[] = [];
    let assignments = 0;
    for (const file of UI_FILES) {
      const text = readFileSync(file, 'utf8');
      // `x.textContent = …;` の右辺(複数行の連結も拾う)
      for (const m of text.matchAll(/\.textContent\s*=\s*([\s\S]*?);\n/g)) {
        assignments += 1;
        const rhs = m[1] ?? '';
        // 文字列リテラルの中だけを見る(識別子や式は対象外)
        for (const lit of rhs.matchAll(/'([^'\\]*(?:\\.[^'\\]*)*)'/g)) {
          const body = lit[1] ?? '';
          if (/\*\*[^*]+\*\*/.test(body) || /`[^`]+`/.test(body)) {
            offenders.push(`${file}: ${body.slice(0, 40)}`);
          }
        }
      }
    }
    expect(assignments, 'textContent への代入を 1 件も拾えていない(走査が壊れている)').toBeGreaterThan(
      20,
    );
    expect(offenders, '画面に出る文字列に記法が書かれている(そのまま記号が見える)').toEqual([]);
  });
});

/**
 * 🔴 **本文を書く action は、忙しい間の門(`BODY_WRITE_ACTIONS`)に必ず載る**
 * (2026-08-19 のレビュー W-4)。
 *
 * ⚠ `toggle-task`(#287)と `calendar-set-date`(#276)は、`toggle-todo` と
 *   **同じ `REQUEST_BODY_REWRITE` を撃つ**のに門から漏れていた ── PKC3 の
 *   `AppPhase` に `'exporting'` は無く、取り込み・書き出し中も `phase` は
 *   `'ready'` のままなので、reducer の門は効かない。止められるのは
 *   `services.busy()` だけであり、その入口がこの配列である。
 * 🔑 **散文では守れない**(2 回とも足し忘れた)ので、
 *   「reducer が本文の書込へ変える action 型」→「それを撃つ binder の action 名」を
 *   **機械で数え上げて**突き合わせる。
 */
describe('本文を書く導線は、忙しい間の門に載っている', () => {
  const STATE = readReducerSource();
  const BINDER = readFileSync('src/adapter/ui/actions/binder.ts', 'utf-8');

  /** reducer の `case 'X':` を境に切って、本文の書込を出す型を拾う。 */
  const writingActionTypes = (): Set<string> => {
    const out = new Set<string>();
    const parts = STATE.split(/\n {4}case '/);
    for (const part of parts.slice(1)) {
      const name = /^([A-Z_]+)'/.exec(part)?.[1];
      if (name === undefined) continue;
      // ⚠ 次の case までを見る(case を跨いで拾わない)
      const body = part.split(/\n {4}case '/)[0]!;
      if (/type: 'REQUEST_BODY_REWRITE'|type: 'PERSIST_ENTRY'/.test(body)) out.add(name);
    }
    return out;
  };

  /**
   * binder の ACTIONS 表を、handler ごとに切る。
   * ⚠ **表の終わりで切る**(2026-08-19 に自分で踏んだ)── file 末尾まで取ると、
   *   最後の handler の本文が**表の外のコード**(別の対応表など)を飲み込み、
   *   無関係な `type: '...'` に満たされて**偽の漏れ**が出る(§1「範囲が広すぎる」)。
   */
  const handlerBodies = (): Map<string, string> => {
    const from = BINDER.indexOf('const ACTIONS: Record<string, ActionHandler> = {');
    // 表は行頭の `};` で閉じる ── そこまでを表と見なす
    const rel = BINDER.slice(from).search(/\n\};\n/);
    expect(rel, 'ACTIONS 表の終わりを読めていない').toBeGreaterThan(0);
    const table = BINDER.slice(from, from + rel);
    const out = new Map<string, string>();
    const marks = [...table.matchAll(/^ {2}'([a-z0-9-]+)':/gm)];
    for (let i = 0; i < marks.length; i++) {
      const start = marks[i]!.index!;
      const end = i + 1 < marks.length ? marks[i + 1]!.index! : table.length;
      out.set(marks[i]![1]!, table.slice(start, end));
    }
    return out;
  };

  /**
   * 🔴 **表の外の helper も 1 段だけ追う**(2026-08-24、変異試験 N5 が教えた)。
   *
   * ⚠ 直す前は handler の**本文だけ**を見ていたので、
   *   `'dual-mkdir': (d, t) => dualCreate(d, t, 'folder'),` のように
   *   **dispatch を helper へ出した瞬間、門の検査から消えていた**。
   *   ⚠ しかもそれは「規則を 1 か所へ寄せる」(§7)をやると必ず起きる形なので、
   *   **良い直しをするほど検査が緩む**という最悪の向きだった。
   * 🔑 helper の本文を取り、handler が**その名前を呼んでいれば**中身を足して見る。
   * ⚠ **1 段だけ**(helper が別の helper を呼ぶ形は追わない)── 追い始めると
   *   file ぜんぶを飲み込んで、§1 の「範囲が広すぎて無関係な散文に満たされる」へ倒れる。
   *   ⚠ 2 段目が要るようになったら、**そのとき**広げる(いま広げると空振りを買う)。
   */
  const helperBodies = (): Map<string, string> => {
    const out = new Map<string, string>();
    // ⚠ **行頭**の宣言だけ(表の中の要素を拾わない)
    for (const m of BINDER.matchAll(/^(?:const|function) ([A-Za-z_][\w]*)\b/gm)) {
      const start = m.index!;
      // 宣言は行頭の `};` か `}` で閉じる ── そこまでを本文と見なす
      const rel = BINDER.slice(start).search(/\n\};?\n/);
      if (rel > 0) out.set(m[1]!, BINDER.slice(start, start + rel));
    }
    return out;
  };

  it('⚠ 数え上げが空振りしていない(表を読めている)', () => {
    const types = writingActionTypes();
    expect(types.size, 'reducer から本文の書込を出す型を 1 つも読めていない').toBeGreaterThan(2);
    expect(types, 'よく知られた書込の型が拾えていない').toContain('TOGGLE_TASK');
    expect(handlerBodies().size, 'binder の表を読めていない').toBeGreaterThan(20);
  });

  /** 名前の一覧(`new Set([...])`)を 1 つ読む。 */
  const setNamed = (name: string): Set<string> =>
    new Set(
      [
        ...(new RegExp(`const ${name}: ReadonlySet<string> = new Set\\(\\[([\\s\\S]*?)\\]\\)`)
          .exec(BINDER)?.[1] ?? '').matchAll(/'([a-z0-9-]+)'/g),
      ].map((m) => m[1]!),
    );

  /**
   * 🔴 **helper を辿って本文をつなぐ**(深さつき)。
   *
   * ⚠ 上の漏れ検査は **1 段だけ**辿る(広げると §1「範囲が広すぎて無関係な散文に
   *   満たされる」へ倒れる)が、下の「遅らせた門」の検査は
   *   **`table-to-csv` → `setTableFormat` → `applyTableFormat`** と **2 段**要る。
   * 🔑 だから**この検査だけ**深さを持たせる ── 対象が 3 つの action に限られており、
   *   探す語(`busy`)も 1 つなので、飲み込みで偽陽性になる余地が小さい。
   */
  const withHelpers = (body: string, helpers: Map<string, string>, depth: number): string => {
    const seen = new Set<string>();
    let out = body;
    let frontier = [body];
    for (let d = 0; d < depth; d++) {
      const next: string[] = [];
      for (const part of frontier) {
        for (const m of part.matchAll(/\b([A-Za-z_][\w]*)\s*\(/g)) {
          const name = m[1]!;
          if (seen.has(name)) continue;
          const h = helpers.get(name);
          if (h === undefined) continue;
          seen.add(name);
          out += h;
          next.push(h);
        }
      }
      frontier = next;
    }
    return out;
  };

  /**
   * 🔴 **名前の門から外した action は、書く瞬間に `busy` を検めている**
   * (着地前レビュー・動線 D3、2026-09-06)。
   *
   * ⚠ `copy-md-block` は表だけでなく**コードの囲み・図の ⧉** も受けるので、
   *   名前で断ると**コピーが 1 つ残らず止まる**(しかも `busy` は添付の取り込みでも
   *   真になるので、押した所と理由が食い違う)。だから門を下流へ移した。
   * ⚠ **移しただけでは tripwire を 1 つ撤廃したのと同じ**である ──
   *   移した先で検めなくなっても、名前の門から外れているので**誰も鳴らない**。
   * 🔑 そこで「遅らせた」と宣言した action は、handler から辿れる所で
   *   `busy` を読んでいることをここで確かめる。
   */
  it('🔴 名前の門から外した action は、書く瞬間に busy を検めている', () => {
    const deferred = setNamed('BODY_WRITE_DEFERRED');
    expect(deferred.size, '遅らせた門の一覧を読めていない(空振り)').toBeGreaterThan(0);
    const handlers = handlerBodies();
    const helpers = helperBodies();
    const blind: string[] = [];
    for (const action of deferred) {
      const body = handlers.get(action);
      expect(body, `${action} の handler を読めていない(空振り)`).toBeDefined();
      /**
       * ⚠ **コメントを落としてから、語ではなく「呼び出しの形」で当てる**
       *   (着地前レビュー・実装 R5、2026-09-06。変異試験が SURVIVED で教えた)。
       * ⚠ 1 稿目は `/\bbusy\b/` を**生の本文**に当てていたので、
       *   `applyTableFormat` の docstring に「`services.busy`」と書いてある限り
       *   **実行部を丸ごと消しても緑**だった ── 守っているつもりの検査が、
       *   自分の解説文に満たされていた(CLAUDE.md §1「範囲が広すぎて散文に満たされる」)。
       */
      const code = stripComments(withHelpers(body ?? '', helpers, 3));
      if (!/\bbusy\s*\??\.?\(/.test(code)) blind.push(action);
    }
    expect(blind, '名前の門から外したのに、書く瞬間に busy を検めていない').toEqual([]);
  });

  it('🔴 本文を書く action が門から漏れていない', () => {
    const types = writingActionTypes();
    /**
     * ⚠ **2 つの一覧の合併で見る**(2026-09-06)── 名前で断つ門
     *   (`BODY_WRITE_ACTIONS`)と、書く瞬間へ遅らせた門(`BODY_WRITE_DEFERRED`)。
     * 🔑 遅らせた側が**本当に検めているか**は、すぐ上の検査が別に見る ──
     *   合併するだけだと「宣言すれば素通り」になる。
     */
    const gate = new Set([...setNamed('BODY_WRITE_ACTIONS'), ...setNamed('BODY_WRITE_DEFERRED')]);
    expect(gate.size, '門の一覧を読めていない(空振り)').toBeGreaterThan(5);
    const helpers = helperBodies();
    // ⚠ 空振り防止 ── helper を 1 つも読めていないなら、下の展開は何もしていない
    expect(helpers.size, 'binder の helper を読めていない(空振り)').toBeGreaterThan(3);
    const missing: string[] = [];
    for (const [action, body] of handlerBodies()) {
      // 🔑 handler が呼んでいる helper の本文を**1 段だけ**足して見る(上の docstring)
      const called = [...body.matchAll(/\b([A-Za-z_][\w]*)\s*\(/g)].map((m) => m[1]!);
      const seen = new Set<string>();
      let scan = body;
      for (const name of called) {
        const h = helpers.get(name);
        if (h !== undefined && !seen.has(name)) {
          seen.add(name);
          scan += h;
        }
      }
      const dispatched = [...scan.matchAll(/type: '([A-Z_]+)'/g)].map((m) => m[1]!);
      if (dispatched.some((t) => types.has(t)) && !gate.has(action)) missing.push(action);
    }
    expect(missing, '本文を書くのに BODY_WRITE_ACTIONS に無い action がある').toEqual([]);
  });
});

/**
 * 🔴 **新しい本文が state に入る所は、全部 `refreshTaskCards` を通る**
 * (2026-08-20。#277 段②-b の宣言が**数を間違えていた**ので、機械で数える形へ変えた)。
 *
 * ## なぜ機械で数えるか
 *
 * `refreshTaskCards` の docstring には「`buildPersist` と `BODY_REWRITTEN` の
 * **2 か所だけ**を通す(数えた数だけ通す ── §7)」と書いてあったが、
 * **`ENTRY_APPENDED` が 3 か所目**として漏れていた。
 * ⚠ 宣言が在るぶん、次に読む人は**数え直さない** ── 誤った安心が配られる。
 *
 * 🔑 板の札は**原文の行番号**を指すので、本文が変わったのに組み直さないと
 *   **押したとき別の行が黙って完了になる**(#277 段②-b で実際に踏んだ形)。
 *
 * ⚠ この検査は**漏れを名指しする**だけで、中身の正しさは見ない
 *   (`refreshTaskCards` を呼んでいれば通る)── 弱いと自覚して使う。
 *   行番号の追従そのものは `tests/adapter/state.test.ts` の変異試験が守る。
 */
describe('新しい本文が state に入る所は、札の組み直しを通る', () => {
  /**
   * 🔴 **コメントを落としてから見る**(2026-08-20、着地前の変異試験が突いた)。
   *
   * ⚠ ここは「**在る**」ことを主張する検査なので、注釈が検査を満たす ──
   *   1 稿目は原文のまま見ていたので、実装から `refreshTaskCards(...)` の**呼び出しを
   *   消しても**、同じ case に書いた解説コメントの中の `refreshTaskCards` の 5 文字に
   *   満たされて**緑のまま**だった(変異 R1 が生き延びて判明)。
   * ⚠ この罠は `tests/docs-parity.test.ts` の `codeOnly` が名指しで戒めているのに、
   *   **同じセッションでそれを引用しておきながら踏んだ**。
   */
  const STATE = readReducerSource()
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');

  /**
   * reducer の `case 'X':` を境に切り、**`openBody` に新しい本文を入れる** case を拾う。
   * ⚠ 「`openBody` の語が在る」では拾いすぎる(読むだけの case も当たる)ので、
   *   **`body:` を持つ object を組んでいる**ことを条件にする。
   */
  const bodyIntoStateCases = (): Map<string, string> => {
    const out = new Map<string, string>();
    for (const part of STATE.split(/\n {4}case '/).slice(1)) {
      const name = /^([A-Z_]+)'/.exec(part)?.[1];
      if (name === undefined) continue;
      const body = part.split(/\n {4}case '/)[0]!;
      /**
       * 🔴 **距離で拾わない**(2026-08-20 に自分で踏んだ)。1 稿目は
       *   `openBody …{0,400}… body: action.body` と**文字数の窓**で書いていたので、
       *   実装に**コメントを 1 つ足しただけで拾う集合が変わった**
       *   (窓の外へ押し出された case が静かに消える)。
       * 🔑 距離を使わず「その case が `openBody` を組み立てていて、かつ
       *   `body: action.<何か>` を書いている」で見る。
       */
      if (/\bopenBody\b/.test(body) && /\bbody:\s*action\.\w+/.test(body))
        out.set(name, body);
    }
    return out;
  };

  /**
   * 🔴 **通さなくてよい case は、理由つきで名指しする**(黙って除外しない)。
   *
   * ⚠ 一覧に足すのは「**板が見ていない本文**」だけである。増やすときは、
   *   その本文が板に届く筋が無いことを**書いてから**足すこと。
   */
  const EXEMPT: Readonly<Record<string, string>> = {
    /**
     * 打鍵ごとの draft。⚠ 板は**保存された本文**を映すので、draft を追う必要が無い
     * ── そして編集中は `SET_VIEW_MODE` が板を開かせない(reducer が捨てる)ので、
     * draft が板に届く筋がそもそも存在しない。⚠ 追ったら 1 打鍵ごとに札を組み直す。
     */
    UPDATE_OPEN_BODY: '打鍵ごとの draft(編集中は板を開けないので届かない)',
    /**
     * 🔴 **2026-10-11(#1376)**:保存していない編集を戻して編集に入る(`restoreBody`)。
     * ⚠ 入るのは**編集中の draft** であって保存された本文ではない ── `UPDATE_OPEN_BODY` と同じ理由で、
     * 編集中は板を開けないので届く筋が無い(`baseline` / `persisted` は disk のまま。保存すれば `COMMIT_EDIT` の
     * `buildPersist` が札を組み直す)。
     */
    START_EDIT: '戻した編集の draft(編集中は板を開けないので届かない。保存で buildPersist が組み直す)',
  };

  it('⚠ 前提: そういう case が実在する(空振り防止)', () => {
    const found = bodyIntoStateCases();
    expect(found.size, '1 件も拾えていない ── 拾い方が壊れている').toBeGreaterThan(0);
    /**
     * ⚠ **既知の顔ぶれを等値で pin する** ── 「件数が N 以上」だと、足した人が
     *   通し忘れても既存の件数で満たされる(§1 の空振り)。
     * 🔴 この一覧は 2026-08-20 に **4 件増えた** ── 実装の docstring は
     *   「2 か所だけ」と宣言していたが、実際は 6 か所(うち 5 か所が要追従)だった。
     * 🔴 **`SECTION_SAVED` が 7 件目**(#1044 段2 3巡目の修理、S1)── 章の保存が
     *   effect 化され、`openBody` に `body: action.body` を新しく組む口が増えた
     *   (`refreshTaskCards` は既に通してある。§7「数えた数だけ通す」)。
     * 🔴 **`CODE_SAVED` が 8 件目**(#1044 段3)── コード枠の保存も同じ形で
     *   `openBody` を新しく組む(`SECTION_SAVED` と全く同じ 3 つの追従を通す)。
     */
    expect([...found.keys()].sort()).toEqual([
      'BODY_LOADED',
      'BODY_REWRITTEN',
      'CODE_SAVED',
      'ENTRY_APPENDED',
      'ENTRY_BODY_REFRESHED',
      'ENTRY_RESTORED',
      'SECTION_SAVED',
      // 2026-10-11(#1376): 保存していない編集を戻して入る `restoreBody`(EXEMPT の注記)
      'START_EDIT',
      'UPDATE_OPEN_BODY',
    ]);
  });

  /**
   * 🔴 **除外の一覧そのものを等値で pin する**(2026-08-20、変異 R8 が突いた)。
   *
   * ⚠ 除外は**自分で書ける逃げ道**である ── 検査が落ちたときに名前を 1 つ足せば
   *   黙る。実際、`ENTRY_RESTORED` / `BODY_LOADED` を除外へ足す変異は**生き延びた**。
   * 🔑 等値で pin してあれば、除外を増やすには**ここも書き換える**しかない ──
   *   そのとき「本当に板へ届かないのか」を書く場所が目の前に出る。
   */
  it('🔴 除外してよいのは、板へ届かない本文だけ(逃げ道を増やせない)', () => {
    expect(Object.keys(EXEMPT).sort()).toEqual(['START_EDIT', 'UPDATE_OPEN_BODY']);
  });

  it('🔴 拾った case が全部 refreshTaskCards を通っている', () => {
    const missing = [...bodyIntoStateCases()]
      .filter(([name]) => EXEMPT[name] === undefined)
      .filter(([, body]) => !body.includes('refreshTaskCards'))
      .map(([name]) => name);
    expect(
      missing,
      `新しい本文を state へ入れているのに札を組み直していない case がある(押すと別の行が完了になる): ${missing.join(' / ')}`,
    ).toEqual([]);
  });

  /**
   * ⚠ `COMMIT_EDIT` / `RETRY_PERSIST` は `buildPersist` 経由なので上の拾い方には
   *   出てこない。**そちらも通っていること**を別に見る(経路ごとに pin ── §7)。
   */
  it('🔴 buildPersist も札を組み直す', () => {
    const from = STATE.indexOf('function buildPersist(');
    expect(from, 'buildPersist を読めていない').toBeGreaterThan(0);
    const fn = STATE.slice(from, STATE.indexOf('\n}\n', from));
    expect(fn, 'buildPersist が札を組み直していない').toContain('refreshTaskCards');
  });

  /**
   * 🔴 **同じ全数走査を、スマートフォルダの当たりにも当てる**
   * (user 要望 2026-08-26「文書側でタグつけしたら勝手にフォルダに落ちる」)。
   *
   * ⚠ 札(`refreshTaskCards`)とまったく同じ構造の穴である ── 新しい本文が
   *   state に入る口は 6 つ在り、**1 つでも通し忘れると、その経路でタグを付けた
   *   ときだけ入れ物が古いまま**になる(user から見ると「付けたのに出てこない」)。
   * 🔑 だから**同じ census を 2 本立てる** ── 片方だけだと、次に口を足した人が
   *   札は直して当たりを忘れる(逆も同じ)。
   */
  it('🔴 拾った case が全部 refreshSmartHits を通っている', () => {
    const missing = [...bodyIntoStateCases()]
      .filter(([name]) => EXEMPT[name] === undefined)
      .filter(([, body]) => !body.includes('refreshSmartHits'))
      .map(([name]) => name);
    expect(
      missing,
      `新しい本文を state へ入れているのに、開いているスマートフォルダを直していない case がある(タグを付けても出てこない): ${missing.join(' / ')}`,
    ).toEqual([]);
  });

  it('🔴 buildPersist も、開いているスマートフォルダを直す', () => {
    const from = STATE.indexOf('function buildPersist(');
    expect(from, 'buildPersist を読めていない').toBeGreaterThan(0);
    const fn = STATE.slice(from, STATE.indexOf('\n}\n', from));
    expect(fn, 'buildPersist が入れ物の当たりを直していない').toContain('refreshSmartHits');
  });
});

/**
 * 🔴 **native のダイアログは、もう使わない**(#299 段④、user 裁定 2026-08-21)。
 *
 * > 「**ブラウザの方のアラートはマウスの動線が多くてウザいから、自前の方が嬉しい**」
 *
 * ⚠ **戻ってこないことの見張り**である。`window.confirm` / `window.alert` は
 *   1 行足すだけで戻せるうえ、戻しても**ほとんどの test は緑のまま**通る
 *   (happy-dom に両方とも無いので、確認の枝が素通りする)── だから
 *   **機械で塞ぐ**しかない。
 *
 * 🔑 捨てた理由を 3 つとも思い出せるように書いておく:
 * ① native のモーダルは**レンダラを止める**ので、CDP から見ると
 *    「画面が固まった」と区別が付かない(2026-08-21 に**存在しない P0** を 1 件
 *    追わせた)② Chromium の「このページにこれ以上ダイアログを表示させない」は
 *    **解除できない**(確認つき操作が全部 dead click になる)
 * ③ 確認の枝が **unit からも smoke からも一度も実行されなかった**
 */
describe('🔴 native のダイアログを使わない(#299)', () => {
  /**
   * ⚠ **コメントを落としてから見る。** この file の中だけでも、上の docstring に
   *   `window.confirm` と書いてある ── 落とさないと**自分の解説文に満たされて**
   *   必ず落ちる(CLAUDE.md §1 で 5 回踏んだ形)。
   * ⚠ 逆に「**在る**」ことの主張ではないので、拾い漏らすほうが危険 ──
   *   だから**呼び出しの形**(`(`)まで含めて狭く当てる。
   */

  const tsFiles = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) tsFiles(full, out);
      else if (name.endsWith('.ts')) out.push(full);
    }
    return out;
  };

  /**
   * 🔴 **門は 1 本の定数にする**(#299 段⑤。着地前レビュー R9)。
   *
   * ⚠ 直す前は、門の側と「空振りしていないか」を見る側が**別の正規表現リテラル**を
   *   持っていた ── 門を壊す変異(`\\s*\\)` を足して引数付きを拾えなくする等)を当てると
   *   **2 本とも緑**になる(CLAUDE.md §7「期待値側と実装側が別の式を持っている」)。
   * ⚠ そして `window.` しか見ていなかったので、**名前を変えるだけの戻し**を通していた ──
   *   TS では `confirm(msg)` / `globalThis.confirm(msg)` / `self.confirm(msg)` がすべて
   *   有効で、lint も黙る(型情報なしの eslint では `no-restricted-globals` が無い)。
   * ⚠ `prompt` も塞ぐ ── いま使っていないが、次に足すなら自前の器に足すべきである。
   */
  const NATIVE_DIALOG =
    /(?:window|globalThis|self)\.(?:confirm|alert|prompt)\s*\(|(?<![.\w$])(?:confirm|alert|prompt)\s*\(/g;

  it('🔴 src に native のダイアログの呼び出しが 1 つも無い', () => {
    const files = tsFiles('src');
    // ⚠ 空振り防止 ── そもそも file を読めていないなら、この検査は何も言っていない
    expect(files.length, 'src の TS を 1 つも読めていない').toBeGreaterThan(50);
    const hits: string[] = [];
    for (const f of files) {
      const code = stripComments(readFileSync(f, 'utf-8'));
      for (const m of code.matchAll(NATIVE_DIALOG)) hits.push(`${f}: ${m[0]}`);
    }
    expect(
      hits,
      `native のダイアログが戻っている(自前の app-dialog.ts を使うこと): ${hits.join(' / ')}`,
    ).toEqual([]);
  });

  /**
   * ⚠ **この検査自身が空振りしていないか**を見る ── 上の正規表現が
   *   「そもそも何にも当たらない書き方」になっていたら、戻されても気づけない。
   * 🔑 **門と同じ定数を使う**(別のリテラルを書いた瞬間、感度を測る意味が消える)。
   * 🔑 **当たるはずの形を全部並べる** ── 綴りを変えただけの戻しを 1 つずつ潰す。
   */
  it('検査そのものが空振りしていない(当たる形なら当たる)', () => {
    const shouldHit = [
      'const ok = window.confirm("x");',
      'const ok = globalThis.confirm("x");',
      'const ok = self.alert("x");',
      'const ok = confirm("x");',
      'const v = prompt("x");',
      'if (!confirm(message)) return;',
    ];
    for (const line of shouldHit)
      expect([...stripComments(line).matchAll(NATIVE_DIALOG)].length, `拾えない: ${line}`).toBe(1);

    // ⚠ 拾ってはいけない形(自前の器・受け渡しの名前・部分一致)
    const shouldMiss = [
      'const a = confirmInApp(root, "x");',
      'await alertInApp(root, "x");',
      'const ok = await deps.ask(message);',
      'const ok = await this.confirm(message);',
      'const deps = { ask: (m: string) => ask(m) };',
    ];
    for (const line of shouldMiss)
      expect([...stripComments(line).matchAll(NATIVE_DIALOG)].length, `誤検知: ${line}`).toBe(0);

    expect(
      stripComments('// window.alert("y") はコメント\n'),
      'コメントを落とせていない',
    ).not.toContain('window.alert');
  });

  /** ⚠ 自前の器が**実在する**こと(消してから検査だけ残さない)。 */
  it('自前の確認ダイアログが在る', () => {
    const dialog = readFileSync('src/adapter/ui/render/app-dialog.ts', 'utf-8');
    expect(dialog, '器が showModal を使っていない').toContain('showModal()');
    expect(dialog, '器が confirm を出す口を持っていない').toContain('export function confirmInApp');
    expect(dialog, '器が知らせる口を持っていない').toContain('export function alertInApp');
  });
});

/**
 * 🔴 **子プロセスの stderr を、親の画面へ漏らさない**(#558)。
 *
 * ⚠ `execFileSync` / `execSync` の既定は「**stderr は親へ素通り**」である
 *   (Node の doc: *stderr by default will be output to the parent process' stderr
 *   unless stdio is specified*)。⚠ **わざと異常終了させる test** はこの既定のせいで、
 *   緑のまま毎回 stderr へ ERROR を吐く。
 *
 * 🔴 **実害が出た**(2026-08-29):全スイートに常在した 2 行を
 *   「上流の錨が本当に外れた」証拠と読み、**存在しない不具合を起票して撤回した**。
 *   CLAUDE.md「**全スイートの stderr は 0 行を保つ**。1 行でも常在すると、
 *   本物のエラーがそこに紛れる」がこの形で効いた。
 *
 * 🔑 **もう 1 つ得がある** ── 既定のままだと `catch` の `err.stderr` は **null** なので、
 *   `out: stdout + stderr` と書いた helper が **stderr を 1 文字も返していなかった**
 *   (5 か所ともそうだった)。明示すると**検査の材料が戻る**。
 *
 * ⚠ **コメントを落とさない。** これは「**bare な呼び出しが無い**」という
 *   *無い* ことの主張なので、広く拾うほうが安全側である(codeOnly の docstring)。
 *   ⚠ そのぶん**行番号が原文どおり**になるので、落ちたとき指せる。
 */
describe('🔴 test が起こす子プロセスは stdio を明示する(#558)', () => {
  const CALL = /\b(execFileSync|execSync|spawnSync)\s*\(/g;

  /** 呼び出しの `(` から対応する `)` までを返す(素朴な括弧数え)。 */
  function callText(src: string, openParen: number): string {
    let depth = 0;
    for (let i = openParen; i < src.length; i += 1) {
      if (src[i] === '(') depth += 1;
      else if (src[i] === ')') {
        depth -= 1;
        if (depth === 0) return src.slice(openParen, i + 1);
      }
    }
    return src.slice(openParen);
  }

  function sitesIn(src: string, file: string): { where: string; call: string }[] {
    return [...src.matchAll(CALL)].map((m) => ({
      where: `${file}:${src.slice(0, m.index).split('\n').length}`,
      call: callText(src, m.index + m[0].length - 1),
    }));
  }

  const sites = textFiles('tests')
    .filter((f) => f.endsWith('.ts'))
    .flatMap((f) => sitesIn(readFileSync(f, 'utf-8'), f));

  it('⚠ 前提: 走査が呼び出しを実際に拾っている(空振り防止)', () => {
    expect(sites.length, '子プロセスの呼び出しを 1 件も拾えていない').toBeGreaterThan(10);
  });

  it('🔴 どの呼び出しも stdio を書いている', () => {
    const bare = sites.filter((s) => !s.call.includes('stdio')).map((s) => s.where);
    expect(bare, `stdio を書いていない(子の stderr が画面へ漏れる): ${bare.join(' / ')}`).toEqual(
      [],
    );
  });

  /**
   * ⚠ 検査そのものが効くこと(括弧数えが壊れたら、この形を見逃す)。
   * 🔴 **見本の名前は組み立てる** ── 字面に置くと、この file 自身が
   *   「stdio の無い呼び出し」として自分の検査に引っかかる(実際 1 度引っかかった)。
   */
  it('⚠ 走査は stdio の有無を見分けられる', () => {
    const name = `exec${'File'}Sync`;
    const bare = `${name}('x', [], { encoding: 'utf-8' });`;
    expect(sitesIn(bare, 'f').length, '見本を拾えていない').toBe(1);
    expect(sitesIn(bare, 'f')[0]!.call.includes('stdio'), '無いのに在ると読んだ').toBe(false);
    const ok = `${name}('x', [], { encoding: 'utf-8', stdio: 'pipe' });`;
    expect(sitesIn(ok, 'f')[0]!.call.includes('stdio'), '在るのに無いと読んだ').toBe(true);
    // ⚠ 行番号は**原文の行**(コメントを落とさないので、ずれない)
    expect(sitesIn(`// a\n// b\n${bare}`, 'f')[0]!.where, '行番号がずれている').toBe('f:3');
  });

});

/**
 * 🔴 **smoke の spec が黙って消えないようにする**(2026-08-29 に実際に消した)。
 *
 * ## なぜ要るか
 *
 * ⚠ CLAUDE.md §9 は「**test file を切り落としても suite は緑になる**」を戒め、
 *   気づけたのは **test の件数**だけだった、と書いている。
 * 🔴 **ところがその件数は `npm test`(unit)のもので、smoke を 1 件も数えていない。**
 *   実際 2026-08-29 に、spec を 1 つ外すつもりで
 *   **その下に在った `#279` の test 66 行ごと**切り落としたが、
 *   `npm test` は **6966 件のまま緑**だった(気づいたのは lint の
 *   「import が使われていない」だけ ── 使っていた行を消したからである)。
 *
 * ## 🔑 数を実数で pin する
 *
 * ⚠ spec を足したらこの数を直す ── 直さないと落ちる = **忘れられない**
 *   (`KNOWN_DEAD` / `EXPECTED_ACTIONS` / お知らせの `KNOWN` と同じ作法)。
 * ⚠ **file 数も見る** ── 1 file を丸ごと消しても、他が増えていれば総数は合いうる。
 */
/**
 * 🔴 **状態の行の「器」に字を直接書かない**(#671、2026-09-04)。
 *
 * ⚠ この器は**字の span と、狭すぎる端末への断り書き(押す口つき)を子に持つ** ──
 *   `status.textContent = …` と書くと、**その子が丸ごと消える**。消えても
 *   例外は出ず、以後の知らせは**画面に出ないまま**になる(いちばん気づけない形)。
 * 🔑 書いてよいのは `statusText` の側だけである。
 */
describe('🔴 状態の行は器ではなく字の所に書く(#671)', () => {
  it('🔴 `status` の器へ textContent を書いている所が無い', () => {
    /**
     * ⚠ **`tests` も見る**(着地前レビュー B-3、2026-09-04)── 直す前は `src` だけを
     *   走査していたので、`tests/smoke/layout.smoke.spec.ts` に**同じ書き方が
     *   残っていた**(器を空にして子ごと消す)。CLAUDE.md「A を直した瞬間に
     *   B はどうかを grep する」。
     */
    const files = [...textFiles('src'), ...textFiles('tests')].filter((f) => f.endsWith('.ts'));
    // 空振り防止 ── 走査が壊れて 0 件になったら気づけない
    expect(files.length, 'src / tests の .ts を 1 件も引けない').toBeGreaterThan(50);
    /**
     * 🔴 **窓で見る**(1 稿目は範囲が広すぎた ── CLAUDE.md §1)。
     *
     * ⚠ 1 稿目は「器の綴り … 120 字以内 … `.textContent =`」という 1 本の正規表現で、
     *   `main.ts` の `regions.status.hidden = …` と、その **4 行下**の
     *   `regions.statusText.textContent = text`(**正しい書き方**)を
     *   1 つの一致として拾い、**直した当の file を不合格にした**。
     * 🔑 だから**行で見て、直前 3 行だけを窓にする**。⚠ そして
     *   **字の所を指す行は窓から外す**(`status-text` / `statusText` が正しい宛先)。
     */
    const HOLDER = /regions\.status\b|REGION\(['"]status['"]\)|\[data-pkc-region=["']status["']\]/;
    const TEXT_OK = /status-text|statusText/;
    const WRITE = /\.(?:textContent|innerHTML)\s*=/;
    const bad = files.filter((f) => {
      const lines = readFileSync(f, 'utf-8').split('\n');
      return lines.some((line, i) => {
        if (!WRITE.test(line)) return false;
        const win = lines.slice(Math.max(0, i - 3), i + 1);
        return win.some((l) => HOLDER.test(l)) && !win.some((l) => TEXT_OK.test(l));
      });
    });
    expect(bad, '器へ直接書いている(子の span と断り書きが消える)').toEqual([]);
  });
});

describe('🔴 smoke の spec は黙って消えない(2026-08-29)', () => {
  it('🔴 spec の file 数と test の件数が変わっていない', () => {
    const files = readdirSync('tests/smoke')
      .filter((f) => f.endsWith('.spec.ts'))
      .sort();
    /**
     * 🔴 **題名(引用符)まで要求する**(#713、2026-09-05)。
     *
     * ⚠ 直す前は `^\s*test(?:\.skip)?\(` だけだったので、**test の中に書いた
     *   `test.skip(条件, 理由)` を 1 件と数えていた** ── 実測で 2 件
     *   (`mermaid-all` の `test.skip(!HEAVY, …)` / `coi` の `test.skip(!jspi, …)`)。
     * 🔴 つまりこの計器は「**spec が黙って消えない**」と名乗りながら、
     *   **spec ではない行**を数えていた(CLAUDE.md §1「数えている対象が名前と違う」)。
     *   ⚠ 害は 2 つ:①合計が実際の spec より多い ②**中の skip 条件を消しただけで
     *   件数が減り、「spec が消えた」という嘘の理由で落ちる**。
     * 🔑 宣言は必ず**題名の文字列**から始まる(`test('…'` / `test.skip('…'`)ので、
     *   引用符を要求すれば条件つきの `test.skip(!HEAVY, …)` は落ちる。
     */
    const counts = files.map(
      (f) =>
        (readFileSync(`tests/smoke/${f}`, 'utf-8').match(/^\s*test(?:\.skip)?\(\s*['"`]/gm) ?? [])
          .length,
    );
    // 空振り防止 ── 数え方が壊れて 0 件になったら気づけない
    expect(counts.filter((n) => n === 0), 'test を 1 件も引けない spec がある').toEqual([]);
    // ⚠ 2026-08-31: `manual-window.smoke.spec.ts`(#645)で +1 file / +2 件
    // ⚠ 2026-09-02: 同 spec に F5 / 配色 / 印刷 / 当て直しの 4 件 + `portable-html` に
    //    about:blank の経路 1 件(#645 段②)で +5 件
    // ⚠ 2026-09-02: `split-frames` に「開き直しても留まったまま」1 件(#505 段② の hotfix)で +1 件
    // ⚠ 2026-09-02: `mod-click` に「畳んだ追記欄を開いてカーソル」1 件(#596 A/③)で +1 件
    // ⚠ 2026-09-02: `context-menu` に「メニューの下の説明欄」1 件(#587 C-3)で +1 件
    // ⚠ 2026-09-02: `context-menu` に「画面の端で開いても収まる」1 件(#587 C-3 の着地後
    //    レビュー ── clamp の分岐を一度も通していなかった)で +1 件
    // ⚠ 2026-09-02: `split-frames` に「幅で畳まれても帯の × で降ろせる」1 件
    //    (#584 / #633 段① ── unit では原理的に届かない)で +1 件
    // ⚠ 2026-09-02: `split-frames` に「幅は足りているのに畳んだと言わない」1 件
    //    (#633 段① ── 数え方の差は実ブラウザでしか出ない)で +1 件
    // ⚠ 2026-09-02: `phone` を新設(#632 段① ── スマホ用画面。重なった 3 面の
    //    見え方・押せるか・図の焼き直しは、実ブラウザでしか測れない)で file +1 / test +7
    // ⚠ 2026-09-02: 同 spec に「隠れた面も大きさを持ち続ける」1 件(変異試験が
    //    `visibility` → `display:none` を SURVIVED にしたので足した)で +1 件
    // ⚠ 2026-09-02: 同 spec に「お知らせは画面いっぱいに出て、今後は出さないで二度と
    //    出ない」1 件(user 裁定の**唯一の逃げ道**を端から端まで見る ── unit は
    //    `muteAnnounce` が呼ばれたことしか見ていなかった)で +1 件
    // ⚠ 2026-09-02: 同 spec に「← 一覧 で戻っても『ノートへ →』で帰れる」1 件
    //    (user 裁定。行が**押せる** = 一覧の面が最前面に居ることは実ブラウザでしか見えない)で +1 件
    // ⚠ 2026-09-03: `touch` を新設(#632 段② ── 触る端末の手当て。
    //    `@media (hover: none)` / `(pointer: coarse)` は happy-dom が評価しないので、
    //    **本当に当たっているか**は実ブラウザでしか分からない)で file +1 / test +7
    // ⚠ 2026-09-03: `timer` に「タブレットの縦(768px)でも 3 本ぶん押せる」1 件
    //    (#632 段② の着地前レビュー ── 3 本目が右端 868px / 窓 768 で押せなかった)で +1 件
    // ⚠ 2026-09-03: `phone` に「340px の断り書き」「360px ちょうどの対照群」
    //    「2 ペインは上下に積む」3 件、`print` に「A5(559px)の紙」1 件
    //    (#632 段③ ── どれも**解けた寸法**なので happy-dom では測れない)で +4 件
    // ⚠ 2026-09-03: `read-columns` に「スマホでは畳んでも理由を言わない」1 件
    //    (#632 段③ の対照群 ── 700px の腕がスマホ用画面に入ったので書き換えた)で +1 件
    // ⚠ 2026-09-03: `phone` に「横に持ったスマホでは積まない」1 件(#632 段③ の
    //    着地前レビュー ── 667×375 で積むと 6 行のうち 1 行しか出ない)で +1 件
    // ⚠ 2026-09-03: `phone` に「集中モードの鍵で見えない畳みが残らない」1 件
    //    (#632 段④ ── 害の本体は localStorage に残ることなので実ブラウザでしか見えない)で +1 件
    // ⚠ 2026-09-04(#671): `phone` の 2 ペインを書き直した ── 積む / 積まないの
    //    2 件を捨て、**向きで回す 1 本**(縦・横で同じ主張を確かめる)+
    //    **パソコンの対照群**(2 枚とも出たまま・行き先のボタンを出さない)にした
    // ⚠ 2026-09-04(#671): `phone` に「押さずに広げたら畳み、狭め直せばまた出る」
    //    1 件(OK で消す側の**対照群** ── これが無いと「一度出たら二度と出ない」
    //    実装が素通りする)。差し引き **+1 件**。
    // 🔴 ⚠ **数えているのは原文の `test(` であって、走る件数ではない** ──
    //    `for (const … ) { test(…) }` は**何本走っても 1 と数える**
    //    (`deep-link.smoke.spec.ts` が前からそう書いている)。
    //    🔑 この計器の主張は「**spec が黙って消えない**」であって
    //    「走った件数」ではない ── 消せば必ず減るので、その主張は成り立つ。
    // ⚠ 2026-09-04(#685 段②): `note-window.smoke.spec.ts` を足して **+1 file / +1 件**
    // ⚠ 2026-09-04(#685 動線レビュー 欠陥 1 / 3): 同じ file に **+2 件**
    //    ①お知らせを閉じずに押しても付箋にノートが出る ②付箋の中から押しても 2 枚目は出ない
    // ⚠ 2026-09-04(#685 着地前レビュー 🔴1): 同じ file に **+1 件**
    //    ③写した URL のタブでも付箋は開ける ④立ち上がる前の 2 度押しでも 1 枚(**+2 件**)
    //    ── 段①(リンクからノートを開く)と段②(別の窓で開く)は**別々に緑でも
    //    繋がっていなければ意味が無い**ので、繋がりを見る腕を 1 本置いた
    // ⚠ 2026-09-04(#690 ①): `center-scroll` に「別のノートを見てから戻ると、
    //    読んでいた場所から出る」**+1 件**(実レイアウトの丸めを挟んで戻ることは
    //    happy-dom では見えない)
    // ⚠ 2026-09-04(#690 ② A′ / I4): `note-window` に **+2 件**
    //    ①追記欄を畳んでいても付箋は追記欄つきで開き、畳んでも本体の記録は動かない
    //    ②付箋を開いた直後、カーソルは追記欄に在る ── どちらも `main.ts` の配線
    //    (`enterNoteWindow`)が呼ばれることを見るので、unit では届かない
    // ⚠ 2026-09-04(#648 段③): `portable-html.smoke.spec.ts` に **+1 件**
    //    (持ち歩ける 1 枚で選んだ配色が blob: の窓の地の色になる ── `file://` 由来の
    //    blob が localStorage に触れなくても、焼いた属性で届くことは実機でしか見えない)
    // ⚠ 2026-09-04(#687 D-1): `phone` に「行を 600ms 押し続けると印が 2 行」1 件
    //    (実ブラウザが指の押下を pointerType: 'touch' で届け、離した後の click を
    //    捨てるかは unit では見えない)で **+1 件**
    // ⚠ 2026-09-04(#693 案 A): 同じ file に **+1 件** ── 付箋で目次を押しても題名と
    //    住所が残る(本物のブラウザが断片を入れ替えて hashchange を撃つ所は unit で届かない)
    // ⚠ 2026-09-04(#663): `phone` に **+2 件** ── ①横向き 844×390 でもスマホ用画面
    //    (「操作を探す」が指に当たる)②対照群 1280×720 はスマホ用画面にならない
    // ⚠ 2026-09-04(#528 案 B): `format-bar` に「図を押すと 5 種の一覧 / Esc / ↓ Enter」
    //    1 件(Enter が焦点のボタンを click にするのは実ブラウザだけ)で **+1 件**
    // ⚠ 2026-09-04(#677): `context-menu.smoke.spec.ts` に「この章をコピー」で章の原文が
    //    閉じの `:::` まで clipboard に入る 1 件(**+1 件**)── 本物の clipboard と
    //    root の委譲は unit では届かない
    // ⚠ 2026-09-04(#655 ①): `append-ui` に「畳んだ追記欄を Alt+クリックで開いて送ると
    //    元どおり畳まれる」**+1 件**(`display: none` が実際に効くかは happy-dom では見えない)
    // ⚠ 2026-09-04(#655 ④): 同じ file に「畳んでいても編集中は出口だけ見える」**+1 件**
    //    (`:has()` が実ブラウザで効いて器が出ることは happy-dom では見えない)
    // ⚠ 2026-09-04(#676 段①): `place-board.smoke.spec.ts` に **+2 件** ── ①右クリック
    //    「ここに付箋を置く」で押した座標が x= / y= になる(器の rect からの座標変換は実ブラウザ
    //    でしか見えない)②角を実マウスで掴むと w= / h= が書き戻る
    // ⚠ 2026-09-04(#673 段②): `deep-link` に「`#pkc?view=schedule` で予定表が中央に出て
    //    集めが終わる」1 件(別窓の boot で `REFRESH_TASK_SCAN` が worker まで届くかは
    //    実ブラウザでしか見えない)で **+1 件**
    // ⚠ 2026-09-05(#684 段①): `body-block-drag.smoke.spec.ts` を足して **+1 file / +2 件** ──
    //    ①実マウスで ⠿ を掴んで落とすと刻印の並びが書き替わり「元に戻す」で戻る
    //    ②段落の字はドラッグで選べる(本物の D&D と選択の判定は happy-dom に無い)
    // ⚠ 2026-09-05(#684 段②): 同じ file に「一覧の行を本文へ落とすとリンクが入る」**+1 件**
    //    (一覧の行が本物の D&D で本文の面まで運ばれ、押せるリンクとして描き直されるのは実ブラウザだけ)
    // ⚠ 2026-09-05(#680): `deep-link` に「`#pkc?view=search` で探す面が中央に出て本文の語で
    //    当たる」1 件(別窓の boot で `searchDetail` が worker まで届くかは実ブラウザでしか
    //    見えない)で **+1 件**
    // ⚠ 2026-09-05(#215): `organize` に「行の上半分に落とすと前へ並べ替わる」**+1 件**
    //    (実 HTML5 D&D と行の中の座標は unit では届かない)
    // ⚠ 2026-09-05(#579): `context-menu` に「章の参照をコピー → 貼って押すと見出しまで送られる」
    //    **+1 件**(本物の clipboard の往復と、見出しが版面の中に来ることは unit では見えない)
    // ⚠ 2026-09-05(#633 段③): `split-frames` に「保存 → 星つきで並ぶ → 載せ直すと同じ順」
    //    1 件(チップの図案と描き直しの流れは実ブラウザでしか見えない)で **+1 件**
    // ⚠ 2026-09-05(#699 / #704): `table-width` と `inspector-fit` の 2 file を足した
    //    (狭い器での折れ方と、実寸の当たり判定は unit では見えない)
    // ⚠ 2026-09-05(#705 / #700): `phone` に 2 件・`context-menu` に 1 件・`inspector-fit` の中身
    // ⚠ 2026-09-05(#706): `touch-targets.smoke.spec.ts` を新設(+1 file / +3 件)──
    //    指の端末で押し所が全数 24px 以上 / 行の字を tap して印が付く / 対照群(マウスは不変)
    // ⚠ 2026-09-05(#706): `touch-targets.smoke.spec.ts` を**新設**(+1 file / **+3 件**)──
    //    指の端末で押し所が全数 24px 以上 / 行の字を tap して印が付く / 対照群(マウスは不変)。
    //    `@media (pointer: coarse)` の規則が何 px になるかは実ブラウザでしか測れない
    // ⚠ 2026-09-05(#701): `phone` に **+2 件**(844×390 で追記欄が畳まれて本文 ≥ 300px・帯から
    //    追記して戻る / 対照群 360×640 は畳まず取っ手の押し所 24px)、`pane-resize` に **+1 件**
    //    (対照群 1440×900 は 1px も変わらない)── 実寸と `elementFromPoint` は実ブラウザだけ
    // ⚠ 2026-09-05(#703): `layout` に **+3 件**(タブレット 768×1024 / 1024×768 で情報が畳んで開き、
    //    「情報」で本文に重なり、もう一度で閉じる・探す欄に 8 字 / 対照群 1440×900 は 3 列のまま)
    //    ⚠ 実測は +2 件(担当が止まった時点の作業を拾ったので、注記の 3 件と食い違う ──
    //    数えたのは実測のほう)
    // ⚠ 2026-09-05(#718): `theme-boot.smoke.spec.ts` を足して **+1 file / +1 件**
    //    (起動の一瞬だけ白くなる、は `dist` を配って実ブラウザでしか見えない)
    // ⚠ 2026-09-05(#722 P2-13): `phone` に「390px の空の PKC で、一覧に『作る』と
    //    『取り込む』が出て押せる」**+1 件** ── 重ねた 3 面の前後関係(覆われていないか)は
    //    happy-dom では原理的に測れない
    // ⚠ 2026-09-05(#722 P2-12): `touch` に「追記の欄に押せない鍵の名前が出ない」**+1 件**
    //    ── `matchMedia('(hover: none) and (pointer: coarse)')` に本物のブラウザが
    //    どう答えるかは、happy-dom では見えない(対照群はマウスの端末の既存 test に足した)
    // 🔴 2026-09-05(#713): 数え方を直して **431 → 429**(条件つきの
    //    `test.skip(!HEAVY, …)` / `test.skip(!jspi, …)` を test と数えていた 2 件)。
    //    さらに `coi` に「JSPI が無い環境では読み直さない」の対照群を足して **+1 件**
    //    ── 上の test が `test.skip` をやめたぶん、その枝を別の test が受け持つ
    // ⚠ 2026-09-05(#723): `palette` に「外から閉じた後でも編集を保存できる」で **+1 件**
    //    (本物の `showModal()` / `close()` の意味論は実ブラウザにしか無い)
    // ⚠ 2026-09-05(#708 段①): `table-copy.smoke.spec.ts` を**新設**(+1 file / **+1 件**)──
    //    ▾ から形を選んで**本物のクリップボードへ入る**か / 器(`<dialog>`)が本当に開いて
    //    押した行が答えになるか / ⧉ と ▾ が右上で**重なって押せなくなっていない**か。
    //    3 つとも happy-dom には無い層である(座標・`showModal()`・`navigator.clipboard`)
    // ⚠ 2026-09-05(#708 段②): `table-format.smoke.spec.ts` を**新設**(+1 file / **+1 件**)──
    //    ①本物の右クリックでメニューが出るか ②メニューの項目から実際に形が変わるか
    //    ③**読み直しても残るか**(本文へ書かれた証拠)。3 つとも happy-dom には無い層である
    // ⚠ 2026-09-05(#708 段④): `md-table-cell.smoke.spec.ts` を**新設**(+1 file / **+1 件**)──
    //    ①押した升に**本物の焦点**が入るか ②`execCommand` の道が通るか(happy-dom には
    //    無いので unit は必ず fallback を通る)③**読み直しても残るか**(disk まで届いた証拠)。
    //    ⚠ 升に `\|` を入れてある ── 逃がし直さないと**確定した瞬間に列が増える**
    // ⚠ 2026-09-06(#722 P2-10): 主の操作の見え方を見る spec を 1 本足した → 88 → 89
    // ⚠ 2026-09-06(#707): 数式の spec を 1 本足した → 89 → 90。
    //    ⚠ かつてここに「unit では原理的に見えない」と書いたが**嘘だった**
    //    (`setMathWorkerSpawn` で偽ワーカーを差せる ── CLAUDE.md §2)。
    //    ここでしか見えないのは「**本物の KaTeX で組めるか / 書体が当たるか**」だけ
    // ⚠ 2026-09-07(#764): その場で計算の spec を 1 本足した → 90 → 91。
    //    ⚠ **ここでしか見えない層が 1 つ在る** —— 答えを差し込んだ後の改行は
    //    `preventDefault` せずブラウザ既定に委ねているので、happy-dom では走らない
    // ⚠ 2026-09-07(#782): 追記のスクロールの spec を 1 本足した → 91 → 92。
    //    🔴 **ここでしか見えない層が本体である** ── 壊れ方は「本文の高さが潰れて
    //    ブラウザが送り位置を 0 に丸める」なので、版面を持たない happy-dom では
    //    **直す前でも位置が動かず、位置を見る検査は必ず緑になる**
    // ⚠ 2026-09-09(#532 S1): 根を配らない場所（sub-path）へ置いて起動させる
    //    spec を 1 本足した → 92 → 93。🔴 **ここでしか見えない層が本体である** ──
    //    `base: './'` は config と生成物でも見れるが、**worker と wasm は
    //    実行時に URL を組み立てる**ので、実際に置いて動かすまで分からない
    // ⚠ 2026-09-09(#532 段 B): 「自分のパソコンで動かす」を押すと一式が落ちる
    //    spec を 1 本足した → 93 → 94。🔴 **ここでしか見えない層が 2 つ**:
    //    ①`<a download>` の実配線(unit は偽の download を差している)
    //    ②配っている物を**配っている場所から相対で**本当に取れるか
    // ⚠ 2026-09-09(#678): コピーした物の履歴を 1 本足した → 94 → 95。
    //    🔴 **ここでしか見えない層が 3 つ**:①本物のクリップボードへ写るか
    //    (unit は navigator.clipboard を差した偽物で見ている)②メニューが出て押せるか
    //    ③localStorage の往復(読み直しても残るか)
    // ⚠ 2026-09-11(#770 段①): 図案が書体から出ていることを見る spec を 1 本足した
    //    → 95 → 96。🔴 **ここでしか見えない**:woff2 は畳まれていて unit から中身を
    //    読めず、happy-dom は書体を持たない ── 「豆腐(□)になっていない」は
    //    実ブラウザでしか言えない(送り幅を素の書体と突き合わせる)
    // ⚠ 2026-09-16(#918 段⑤d-2/d-3): 本文に書いた名前つき csv の表が**つながり図に
    //    四角として出る**ことと、**線が 0 本のときの理由文**を見る spec を 1 本足した
    //    → 96 → 97。🔴 **ここでしか見えない層が 2 つ**:①本文の csv は
    //    **引くたびに temp へ組み立てる**ので、実際に worker が `csv_columns` を
    //    作って ER がそれを読むところは**本物の sqlite でしか通らない**
    //    ②「繋ぐ」を入にすると**理由は残り、誘いだけ消える**という 2 段の字は、
    //    描画と state をまたぐので unit では片側しか見えない
    // ⚠ 2026-09-20(#1017 段⓪): 「システム」の先頭の目次(押すと節へ / 「上へ」で戻る /
    //    hash を壊さない / 改名のお知らせ)を 1 起動で通す spec を 1 本足した → 97 → 98
    // ⚠ 2026-09-21(#1017 段④a): 何も選んでいないときの右の列(コレクションの件数 +
    //    書き出し 4 つ)を 1 起動で通す spec を 1 本足した → 98 → 99
    // ⚠ 2026-09-21(設計 doc §7、段②a): メッセージ(一覧に出ない / 開くと中央に出る /
    //    編集が出ない / hash 不変)を 1 起動で通す spec を新設 → 98 → 99。
    //    🔴 ここでしか見えない層:「開いた面が普通のノートの detail と同じ骨組みで
    //    描かれ、しかし『編集』が DOM に無い」は unit(happy-dom)でも見えるが、
    //    「左の一覧(実 DOM)に絶対混ざらない」ことは実ブラウザでしか言えない
    // ⚠ 段④a と段②a を同じ日に足したので 98 → 100
    // ⚠ 2026-09-21(#1017 段④b): 左下のバックアップと情報ペインの
    //    バックアップ(このノート)が別の末尾(`.pkc3-full.zip` / `.pkc3-notes.zip`)を
    //    落とすことを見る spec を 1 本足した → 100 → 101。🔴 **ここでしか見えない**:
    //    unit は `deps.download` を差し替えて見るので、本物の `<a download>` 経路
    //    (`downloadBlob`)は 1 度も通っていない
    // ⚠ 2026-10-02(#275 段①): PDF を PKC の画面で読む窓の spec を 1 本足した → 101 → 102。
    //    🔴 ここでしか見えない:窓は別 HTML・別 worker・別 browsing context で、頁が PNG の `<img>` に焼かれて
    //    外れた頁の ObjectURL が返ること / 字を選んで本体のノートへ届くことは、実ブラウザでしか言えない
    // ⚠ 2026-10-07(#1407 段①): ブラウザの AI(WebMCP)の道具 4 本の spec を 1 本足した → 102 → 103。
    //    🔴 ここでしか見えない:許可のダイアログ(フォーカス・3 択)→ 結果、設定の一覧が描き直さずに変わる、
    //    作っても読んでいるノートが動かない、2 枚目のタブには登録されない ── 配線の合成は unit では片側ずつしか見えない
    // ⚠ 2026-10-11(#1525): 図の多い長いノートで、別のノートを選んでから戻ると読んでいた塊が戻る spec を 1 本足した → 103 → 104。
    //    🔴 ここでしか見えない:図が焼けて高さが変わる(unit に版面は無い)ので、戻した位置のずれは実ブラウザでしか出ない
    // ⚠ 2026-10-11(#1376): 保存していない編集を次に開いたとき戻す spec を 1 本足した → 104 → 105。
    //    🔴 ここでしか見えない:タブが死んだ後の次の起動で、IndexedDB の控えが読めて 1 行が出る / 戻すと編集欄に字と題名が入る
    //    (本物の IndexedDB と本物の起動が要る。unit は置き場もタブの死も持たない)
    // ⚠ 2026-10-11(#683 段③): 画像に描き込む spec を 1 本足した → 105 → 106。
    //    🔴 ここでしか見えない:別ウィンドウの canvas に実際に描いた画素と、保存した画像・元の画像の画素の比較は happy-dom に無い
    // ⚠ 2026-10-12(#1467 段 6): 5,000 行超のノートだけ画面の外を飛ばす spec を 1 本足した → 106 → 107。
    //    🔴 ここでしか見えない:`content-visibility: auto` が塊を実際に飛ばすか / 目次で飛んだ先が落ち着くか / ブラウザの検索が飛ばした塊の字を見つけるかは、版面を持つ実ブラウザだけ
    // ⚠ 2026-10-25(#281 ① / #277 / #683 ①): `builtin-apps.smoke.spec.ts` を**新設**(+1 file / **+3 件**)── 組み込みアプリ 3 つ
    //    (関係グラフ / 予定表のカンバン / 計った時間)を実ブラウザで押す。🔴 ここでしか見えない:節点・列・行が本当に押せる所に在る
    //    (`elementFromPoint`)/ HTML5 の drag が列に届いて保存された本文が変わる / タイマーを止める → 本文 → worker の走査 → 面の全段 /
    //    8 枚になって「⋯」の下へ畳まれたタブが名前つきで押せる。107 → 108。起動の予算は 560 のまま(実数 536、残り 24)。
    // ⚠ 2026-10-25(#952 A2/A4/A5/B1): `capture-finish.smoke.spec.ts` を**新設**(+1 file / +1 件)と、`portable-html.smoke.spec.ts` に 1 本(+1 件)。
    //    🔴 ここでしか見えない:本物の AudioContext 復号 → ワーカー(RNNoise の wasm)→ opus の新しい添付 / WebCodecs の VP8 復号 + OffscreenCanvas → PNG /
    //    チャプターの時刻を押すと <video> の再生位置が動く / `file://` の 1 枚で声のワーカーの wasm が動的 import で解ける。108 → 109。起動の予算は 560 のまま(実数 543、残り 17)。
    // ⚠ 2026-10-25(#1038 A1/B1/C1/C2/D1/F1): `pkc2-gaps.smoke.spec.ts` を**新設**(+1 file / **+2 件**)。
    //    🔴 ここでしか見えない:落ちてきた file の中身(選んだ題名だけ / 取り込み直せる)/ localStorage を挟んだ再読み込み後の保存した検索 /
    //    本物の CSS での危険色・太字 / 本物の beforeprint で付いて afterprint で消える目次 / OPFS が取れない起動での隣のボタン。
    //    109 → 110。起動の予算は 560 のまま(実数 545、残り 15)。
    // ⚠ 2026-10-26(#1449 / #1450 / #426 段②): `inline-complete.smoke.spec.ts` を**新設**(+1 file / **+2 件**)。
    //    🔴 ここでしか見えない:本物のキー入力(Tab / Esc が欄の既定を奪えているか)/ caret の真下に出る実座標 / 右クリックで書いた日付が保存まで届く。
    //    110 → 111。起動の予算は 560 のまま(実数 547、残り 13)。
    // ⚠ 2026-10-26(#1456 / #1223 / #677 / #1459): `form-input.smoke.spec.ts` を**新設**(+1 file / +1 件)と、既存の道中に 3 本(+3 件):
    //    1 面のライブエディタに SQL の答え(live-editor)/ 章を添付ごとコピーして貼ると画像が取り込まれる(paste-image)/ 章を集めた報告書の
    //    閲覧用 HTML とメール下書き(export-entry-html)。🔴 ここでしか見えない:読む面の入力欄に実際に打って保存 → 再読み込みで欄に戻る /
    //    表の升が増える / content-visibility 下の見えるときだけの SQL / 実クリップボードの data: 画像を貼って添付になる / 落ちてきた file とクリップボードの中身。
    //    111 → 112。起動の予算は 560 のまま。
    // ⚠ 2026-10-27(#1380): `file-drag-hint.smoke.spec.ts` を**新設**(+1 file / +1 件)。🔴 ここでしか見えない:外のファイルを入れた間だけ縁に実際の線
    //    (computed の outline)が出る / 本文・中央・一覧の `getBoundingClientRect` が 1px も動かない / dragleave・Esc・drop で消える。112 → 113。
    // ⚠ 2026-10-27(#1380 レビュー / #475 項目 5): 同 spec が 1 → 3 本(畳まれたステータスバーのままラベルに出る / 編集中の字と本文の欄の字 / 窓内の <img> のドラッグ)で +2 件、
    //    `contacts.smoke.spec.ts` に「空の連絡先のタブが ⋯ へ回り、そこから開ける」1 件で +1 件。束 A 着地後の 556 → 559(file 数は 113 のまま)。
    // ⚠ 2026-10-26(#1441 / #1439 / #283 / #1455 / #1448): `structure.smoke.spec.ts` を**新設**(+1 file / **+4 件**)。
    //    🔴 ここでしか見えない:ログの月の行・すべて畳むが本物の描画で画面から消える / 見出しの右クリックの切り出し → 戻すが本物の保存を通って
    //    本文が 1 字も変わらない / 予定の面の担当の選択が本物の札を絞る / ワークスペースの足す → 切り替え(読み込み直し)→ 器ごとにノートが分かれる
    //    (OPFS の本物)/ 白紙の手書きの窓(別ウィンドウ)→ 保存 → 板に画像の付箋。113 → 114。
    // ⚠ 2026-10-29(#1087 台帳④ / #1455 後半): `left-list-sync.smoke.spec.ts`(3,000 件の左の一覧 / PC のフォルダとの同期)。114 → 115。
    // ⚠ 2026-11-21(#2001 段 4): `current-line.smoke.spec.ts` を**新設**(+1 file / +1 件)。折り返した行・スクロール・画素・5000 行の重さ。117 → 118。
    // ⚠ 2026-11-22(#2000 段 3): `sync-folder.smoke.spec.ts` を**新設**(+1 file / +2 件)。🔴 ここでしか見えない:2 つのブラウザの保存領域の間で
    //    本物のフォルダの handle(OPFS)を通して同期する / 読み直しても IndexedDB に保存した handle で続ける / 読み込みの見張りが本物の IndexedDB で効く。118 → 119。
    // ⚠ 2026-11-22(#2018 1): `log-order.smoke.spec.ts` を**新設**(+1 file / +1 件)。🔴 ここでしか見えない:CSS の `order` で
    //    新しい記録が画面の上に来る / ふつうのノートの段落が 1px も動かない(flex はログの新しい順だけ)/ 設定画面と双方向。119 → 120。
    // ⚠ 2026-11-22(#2018 8): `log-visual.smoke.spec.ts` を**新設**(+1 file / +1 件)。🔴 ここでしか見えない:日の行の段差・
    //    入れ子の字下げと一段小さい字・縦線が 1 本につながる(画素の位置)・紙では出さない・明暗のスクリーンショット。120 → 121。
    // ⚠ 2026-11-22(#2000 段 4a-4): `sync-s3.smoke.spec.ts`(作り物の S3 サーバと分離した実ブラウザ 2 台)。121 → 122。
    // ⚠ 2026-11-22(実機の UI の崩れ 9 件): `ui-breakage.smoke.spec.ts`。122 → 123。
    // ⚠ 2026-11-22(A1): `nav-history.smoke.spec.ts`(マウスの戻る・進む / ブラウザの戻る / PWA の ‹ ›)。123 → 124。
    // ⚠ 2026-11-22(#1982 A4): `crumb-path.smoke.spec.ts` を**新設**(+1 file / +2 件)。🔴 ここでしか見えない:枠の余白を実マウスで押して入力になる /
    //    実 Chromium の焦点・Esc・外れで元へ戻る / 同名フォルダは候補を選ぶまで入らない。124 → 125。
    // ⚠ 2026-11-22(#1982 A3): `tooltip.smoke.spec.ts` を**新設**(+1 file)。125 → 126。
    // ⚠ 2026-11-23(B1): `log-card.smoke.spec.ts` を**新設**(+1 file / +2 件)。ログのカードの輪郭・時刻の帯の廃止・表とコードのカード内の収まり・情報ペインの 4 枚。126 → 127。
    // ⚠ 2026-11-23(B2): `neon-glow.smoke.spec.ts` を**新設**(+1 file / +1 件)。輪郭の近接発光(ログ・表とコードの器・情報ペイン・バー)の画素と、動きを減らす・スマホ幅で付かないこと。127 → 128。
    // ⚠ 2026-11-23(メッセージの入口 + 簡易履歴 + 消せる浮き札): `message-popover.smoke.spec.ts` を**新設**(+1 file / +5 件)。🔴 ここでしか見えない:grid に帯の行が無い・
    //    浮き札が出ても配置が動かない / 本物のホバーの遅延と離脱・クリック・Esc・外・焦点の戻り / top layer が画面に収まる(PC とスマホ幅)/ 浮き札の × と「元に戻す」。129 → 130。
    // ⚠ 2026-11-23(#1442 段②): `sql-panes.smoke.spec.ts` を**新設**(+1 file / +3 件)。🔴 ここでしか見えない:3 ペインの寸法・境目を掴む実マウス・木の押しがキャレットの位置へ入る・別ウィンドウ。130 → 131。
    // ⚠ 2026-11-24(Stage 2 PR-1): `neon-perf` / `visual-audit` の 2 spec を新設(+2 file / +3 件)。131 → 133。
    // ⚠ 2026-11-24(Stage 2 PR-3): `stage2-pr3.smoke.spec.ts` を**新設**(+1 file / +8 件)。133 → 134。
    // ⚠ 2026-11-24(#1442 S3-2): `toolbar-fold.smoke.spec.ts` を**新設**(+1 file / +5 件)。🔴 ここでしか見えない:ファイラー以外のタブで頭が隠れて一覧が上へ上がる(実座標)・
    //    スマホ幅でメッセージの入口が残る・「+ リンクを追加」を実クリックで開閉(焦点・Esc)・奥へ回した操作がメニューを開くまで見えず開くと画面の中で効く・2 ペインのメニューが上へ開く。134 → 135。
    // ⚠ 2026-11-25(Stage 4): `code-badge-gap.smoke.spec.ts` を新設。135 → 136。
    // ⚠ 2026-11-26(#2066 段 5-B): `sync-selective.smoke.spec.ts` を**新設**(+1 file / +1 件)。🔴 ここでしか見えない:設定 → 実マウスの右クリック → 一覧の印と情報ペイン →
    //    書き出した差分ファイルの中身(私的なメモが入らない・外しても削除の記録が出ない)→ 全体 / 同期オフで画面から消える、を DB と描画を通して見る。136 → 137。
    // ⚠ 2026-11-26(v4.0 Phase 1 / PR-03): `page-layout.smoke.spec.ts` を**新設**(+1 file / +3 件)。🔴 ここでしか見えない:情報ペインの選択欄 → 前書き →
    //    本文の器と @page への反映 / 別のノートへ漏れない / 印刷レイアウト表示の紙の寸法・改ページの破線と字・印刷では消える / スマホ幅で横に溢れない /
    //    ノートの段組みが通常表示では横送り・印刷レイアウトでは紙の中の縦流しになる。137 → 138。
    // ⚠ 2026-11-26(v4.0 Phase 1 / PR-04): `word-format.smoke.spec.ts` を**新設**(+1 file / +2 件)。🔴 ここでしか見えない:実マウスの mousedown で
    //    帯の ▾ が本文の欄 / 1 画面編集の行から焦点を奪わない・描かれた色 / 下線 / 揃え / 字下げの見た目・ページ設定 ▾ のポップオーバーの置き場所と
    //    情報ペインとの一致・帯の折り返し(塊の途中で切れない)とスマホ幅の 1 段。138 → 139。
    // ⚠ 2026-11-26(v4.0 Phase 1 / PR-05): `rich-editor.smoke.spec.ts` を**新設**(+1 file / +2 件)。🔴 ここでしか見えない:実マウスで段落を押すと
    //    `contenteditable` のセルが開き、実打鍵と帯(▾ の一覧を含む)がセルから焦点を奪わずに効く・確定した原文がプレーンな PKC-Markdown で
    //    ほかのブロック(コード・:::format)が 1 バイトも変わらない・フラグ OFF では今までどおり。139 → 140。
    // ⚠ 2026-11-26(v4.0 Phase 2 / PR-07): `widget-bridge.smoke.spec.ts` を**新設**(+1 file / +1 件)。🔴 ここでしか見えない:実ブラウザの
    //    opaque origin の箱で、`id=` の在るウィジェットの `localStorage` が再読み込みをまたいで残り、配色の切り替えで箱が読み直されない。140 → 141。
    // ⚠ 2026-11-26(v4.0 Phase 2 / PR-09): `canvas-board.smoke.spec.ts` を**新設**(+1 file / +1 件)。🔴 ここでしか見えない:枠が器を切り取り
    //    transform で拡大・縮小して見える・縮小した板で実マウスの掴みがカーソルに付いてくる・負の所へ離すと本文に負の x= / y= が書かれ線が付いてくる。141 → 142。
    // ⚠ 2026-11-26(v4.0 Phase 3 / PR-12): `viewer-3d.smoke.spec.ts` を**新設**(+1 file / +2 件)。🔴 ここでしか見えない:3D の無いノート・外部 URL の図では
    //    Three.js の chunk を 1 度も取りに行かず、図は遅延で読まれて実際の GPU の描画面(または 2D 簡易表示)に出て、実マウスで回せる・STL の添付が別のノートへ移ると外れる。142 → 143。
    // ⚠ 2026-11-26(v4.0 Phase 3 / PR-13): `graph-gpu.smoke.spec.ts` を**新設**(+1 file / +1 件)。🔴 ここでしか見えない:関係グラフの通常の図では
    //    Three.js の chunk を 1 度も取りに行かず、大規模 / 3D は遅延で読まれて実際の GPU の描画面(または 2D 簡易表示)に出て、実マウスで回せ、点を押すとノートが開き、通常へ戻すと外れる。143 → 144。
    expect(files.length, 'smoke の spec file が増減した(足したらこの数を直す)').toBe(144);
    // ⚠ 2026-11-21(#1982 段 5-3): `note-tabs.smoke.spec.ts` を**新設**(+1 file / +1 件)。🔴 ここでしか見えない:有効なタブが
    //    本物の CSS で形(太字・左端の線)になる / 1 枚では場所を取らない / 印刷の media で消える(unit は字の有無しか見られず、
    //    詳細度と順番で負けて紙に出ていたのをこの spec が見つけた)。116 → 117。
    // ⚠ 2026-11-20(#1982 段 4): `note-label.smoke.spec.ts` を**新設**(+1 file / +2 件)。🔴 ここでしか見えない:紙の配色の地が描画の結果としてトークンの色になる /
    //    色ラベルの左端の線が先頭のセルの box-shadow に実際に出る / 読み直しても色が残る(storage まで届く)/ 色の札で行が絞られる。115 → 116。
    // ⚠ 2026-11-22(#2018 1): `log-order.smoke.spec.ts` の 1 件 → 582 → 583
    // ⚠ 2026-11-22(#2018 8): `log-visual.smoke.spec.ts` の 1 件 → 583 → 584
    // ⚠ 2026-11-22(#2018 フォロー): `log-order.smoke.spec.ts` に新しい順の移動の断り 1 件 → 584 → 585
    // ⚠ 2026-11-22(#2000 段 4a-4): `sync-s3.smoke.spec.ts` 1 件 → 585 → 586
    // ⚠ 2026-11-22(実機の UI の崩れ PR A): `log-order.smoke.spec.ts` 2 件 + `ui-breakage.smoke.spec.ts` 4 件 → 586 → 592
    // ⚠ 2026-11-22(実機の UI の崩れ PR B): `ui-breakage.smoke.spec.ts` に 5 件 → 592 → 597
    // ⚠ 2026-11-22(A1): `nav-history.smoke.spec.ts` 3 件 → 597 → 600
    expect(
      counts.reduce((a, b) => a + b, 0),
      'smoke の test が増減した(足したらこの数を直す)',
    // ⚠ 2026-09-05(#708 段①、着地前レビュー C-1): 指の端末で右上の 3 つが重ならない
    //    ことを見る 1 本を足した(⧉ と ▾ が 24px になるので ‹/› が 2px 食い込んでいた)→ 456 → 457
    // ⚠ 2026-09-06(#708 裁定②): ▾ の小窓から形を変える 1 本と、
    //    `:::` の中では出さない 1 本を足した → 462 → 464
    // ⚠ 2026-09-06(#745): 3 本足した → 459 → 462。⚠ **同じ tick で撃つ**必要がある
    //    (`locator.click()` は要素が落ち着くのを待つので、待った回はこの不具合を
    //    またいで緑になる ── 1 稿目はそれで直す前でも緑だった)。足したのは
    //    ①升を続けて 2 つ打てる ②Escape で消した字が戻らない
    //    ③**csv の側**(升の口を焼く場所は 2 つ在るので、経路ごとに置く)
    // ⚠ 2026-09-06(#750 I1): `Tab` で右・`Enter` で下へ、押し直さずに続けて打てる
    //    1 本を足した → 464 → 465。⚠ **unit では原理的に見えない** ── 隣を開けるのは
    //    `applyBlocks` が塊を差し替えた**後**で、その経路は実物の描画でしか走らない
    //    (#745 と同じ理由)。観測点は「欄が開いた」ではなく**読み直しても残る字**にした
    // ⚠ 2026-09-06(#722 P2-11): 本文が列の中央に置かれ、**表が段落と同じ左端に揃う**
    //    1 本を足した → 465 → 466。⚠ happy-dom に版面は無いので unit では原理的に見えない
    // ⚠ 2026-09-06(#722 P2-10): 主の操作だけ**地と字が反転して見える** 1 本を足した
    //    → 466 → 467。⚠ unit は印が付いているかしか見られない ── **本当に濃いか**と
    //    **乗せても濃いまま**(`button:hover` のほうが詳細度が高い)はここでしか見えない
      // ⚠ 2026-09-06(#707): 数式の 1 本を足した → 467 → 468。着地前レビューを受けて
      //    さらに 2 本(書き間違えた式 / 書式パネルの「数式」)→ 468 → 470
      // ⚠ 2026-09-06(#750 I2): 指で触る端末の升の印と、**その対照群**
      //    (マウスの端末には出さない)で 2 本 → 470 → 472
      // ⚠ 2026-09-07(#764): 計算する 1 本と、**その対照群**(式でない `=` は
      //    ただ改行する)で 2 本 → 472 → 474。着地前レビューを受けて
      //    **引用の行でも取り消せる** 1 本(#765 をこの PR で直した)→ 474 → 475
      // ⚠ 2026-09-07(#773): 全角で打つと式ごと半角になる 1 本 → 475 → 476。
      //    ⚠ **unit では見えない層が 2 つ** ── 半角へ直す一手と答えを挿す一手が
      //    続けて撃たれても位置がずれないか / 取り消しで打った全角へ戻れるか
      // ⚠ 2026-09-07(#749): 引用の中の升を押して打ち、**`>` が動かない**ことを
      //    開き直して見る 1 本 → 476 → 477(file は増えていない)
      // ⚠ 2026-09-07(#782 A): 別の窓が追記してもこちらが飛ばない 1 本 → 477 → 478
      // ⚠ 2026-09-07(#782 B): 追記した窓は**足した所へ送る** 1 本と、
      //    **対照群 2 本**(①見えているなら動かさない ②空のまま押しても動かない)
      //    → 478 → 481。⚠ ①が無いと「常に一番下へ飛ばす」実装が、
      //    ②が無いと「`lastAppend` が動いた回だけ」の門が、それぞれ素通りする
      //    (実測:どちらも変異が生き延びた)
      // ⚠ 2026-09-07(#780): 原文に無い升を押して打ち、**開き直しても残る** 1 本
      //    → 481 → 482。⚠ unit では押して打つ往復が通せない(欄を開くのも、
      //    確定して本文へ届くのも実 DOM の話である)
    // ⚠ 2026-09-07(#743): 引用と `:::` の中でも形を変えられることを見る 1 本を足した
    //    → 482 → 483。🔴 **ここでしか見えない層が本体である** ── 壊れ方は
    //    「升の字は 1 文字も変わらないのに、表だけ引用から抜け落ちる」なので、
    //    升を数える unit では見えない(見えるのは `blockquote` の中に在るか、である)。
    //    ⚠ 同じ波で `table-copy` の「::: では出さない」の**台を差し替えた**
    //    (裁定で出るようになったため → 閉じていない csv の囲みへ。件数は変わらない)
    // ⚠ 2026-09-08(#761): 編集中の「+ ノート」が薄くなり、鍵で撃つと理由が出ることを
    //    見る 1 本を足した → 483 → 484。🔴 **ここでしか見えない層が 2 つ**:
    //    ①**`disabled` に CSS が本当に効くか**(happy-dom は CSS を組まないので属性しか
    //    見えない)②**本物の鍵**を撃ったときに画面へ理由の 1 行が出るか(unit は
    //    `runGlobalCommand` を直に呼ぶので、鍵の配線を通らない)。
    //    ⚠ 🔴 2026-09-08 に註記を直した ── ここには「主の印を外し忘れると濃いままになる」と
    //    書いてあったが**嘘**だった(薄さは `button:disabled` の 1 本だけが出す。
    //    印を落としても薄さは変わらない)。印そのものは spec の側で直に見ている
      // ⚠ 2026-09-08(#722): 本文の置き場所の smoke を 1 本足した
      // ⚠ 2026-09-08(#750 I2): 指で触る端末への合図の smoke を 1 本 +
      //    「マウスの端末には出さない」対照群を 1 本(変異 S4 を殺すのに要る)
      // ⚠ 2026-09-08(#684 段④): 外から落とした file が**落とした所**へ入る smoke を
      //    1 本足した → 488 → 489。🔴 ここでしか見えない層:実レイアウトの座標で
      //    `DataTransfer(Files)` を受け、bytes を IDB へ置き、本文を書き替えて
      //    **絵として描き直す**往復(unit は「位置が渡る」までしか見ない)
      // ⚠ 2026-09-09(#684 段③): 塊を一覧の行へ落として**別のノートへ移る**まで見る
      //    smoke を 1 本足した → 489 → 490。🔴 ここでしか見えない層:一覧の行が
      //    **落とし先になっているか**(`data-pkc-drop` はフォルダにしか付いていないので、
      //    unit の台を作った時点では気づけず、実ブラウザで初めて「落ちない」と分かった)
      // ⚠ 2026-09-09(#684 ㋑): 横に留めた枠へ file を落とすと**その枠のノート**へ
      //    入るまで見る smoke を 1 本足した → 490 → 491。🔴 ここでしか見えない層:
      //    **本当に 2 枠並んでいる**状態で、留めた枠の座標に線が出て、
      //    **その枠の本文だけ**が描き直され、主の枠が 1 文字も動かないこと
      // ⚠ 2026-09-09(#812): 狭い画面でマニュアルの目次が畳まれる smoke を 1 本
      //    足した → 491 → 492。🔴 ここでしか見えない層:`details` の閉じ方は
      //    ブラウザによって違う(古い実装は中身に display:none、新しい実装は
      //    ::details-content の content-visibility)── CSS には両方書いたが、
      //    **どちらが効いたかは CSS からは読めない**ので、実物で見るしかない
      // ⚠ 2026-09-09(#532 S1): sub-path に置いて起動・保存まで見る 1 本
      //    → 492 → 493。⚠ **門は 3 段ある**（config = `tests/build-config.test.ts` /
      //    生成物 = `scripts/dist-inspect.mjs` / 実配信 = この spec）。
      //    実測：`base` を `'/'` へ変異させると 3 段とも鳴った
      // ⚠ 2026-09-09(#532 段 B): 一式が落ちて、中に sw.js まで入っていることを見る
      //    1 本 → 493 → 494。⚠ サーバを立てるところまではやらない(固定ポートを掴むと
      //    他の spec とぶつかる)── そちらは手元の probe で通した
      // ⚠ 2026-09-09(#678): コピーした物が残り、選ぶともう一度コピーされる 1 本
      //    → 494 → 495
      // ⚠ 2026-09-11(#770 段①): 図案が書体から出ていることを見る 1 本 → 495 → 496
      // ⚠ 2026-09-12(#855 段 0): **ずっと前から「毎日」**と書いた行が今日の予定に
      //    出ることを見る 1 本 → 496 → 497。🔴 ここでしか見えない層:展開の関数は
      //    unit が直に呼べるが、**関数が返しているのに升目に札が出ない**(窓の切り方と
      //    描画が間に挟まる)は実物でしか見えない。⚠ 既存の「毎週」の道中には
      //    載せられない ── `毎日` を足すと**窓の全部の日に札が増え**、あちらの
      //    数の assert 4 か所が意味を変える(1 test = 1 主張)
      // ⚠ 2026-09-13(#857 段①b-2): タイルを**指で長押し**して並べ替えモードに入り、
      //    押しても窓が開かず、「上へ」で動き、「並べ替えを終える」で抜ける 1 本
      //    → 497 → 498。🔴 ここでしか見えない層:**窓が本当に開かないこと**
      //    (`context.pages()` の枚数)は happy-dom からは見えない。
      //    ⚠ 起動を 1 つ増やした(490/500)── 既存の道中はどれも指の pointer を
      //    撃っておらず、600 行の状態遷移の途中へ割り込むほうが壊す危険が大きい
      // ⚠ 2026-09-13(#857 段③): **グループそのものを動かす**ところを通す 1 本
      //    → 498 → 499。🔴 ここでしか見えない層:**この動線に検査が 1 つも無かった**
      //    ── いままでの fixture は**名前付きグループが 1 つしかなく**、
      //    `planGroupMove` が端で必ず空の計画を返すので、「上へ」を押しても
      //    **確認の小窓の経路に一度も入らない**(全量を回しても緑になる型の穴)。
      //    ⚠ 既存の道中には載せられない ── あの test は 700 行先まで
      //    タイルの数と位置を直に書いているので、群をもう 1 つ追加すると全部意味が変わる。
      //    ⚠ 起動を 1 つ増やした(490 → 491/500)
      // ⚠ 2026-09-13(#856 段②): **リンクを追加して、リンク先の印を取り込む**ところを
      //    通す 1 本 → 499 → 500。🔴 ここでしか見えない層:**この動線に検査が
      //    1 つも無かった** ── 「リンクを追加」(#401)も「取り込む」も、
      //    smoke を全数 grep して 0 件だった。
      //    🔑 足し先を**このアプリ自身のアドレス**にしたので外へ 1 バイトも出ず、
      //    しかも `index.html` が自分で `<link rel="icon">` を宣言しているため、
      //    **2 段構えの 2 段目(ページを読んで印を取る)が本当に通る**。
      //    ⚠ 既存の道中には載せられない ── URL のタイルを作る smoke が 1 本も無い。
      //    ⚠ 起動を 1 つ増やした(491 → 492/500)
      // ⚠ 2026-09-16(#918 段⑤d-2/d-3): 本文の csv の表が図に出て、押すと SQL が
      //    組まれ、走らせると中身が出るところまでを 1 本で通す → 500 → 501。
      //    ⚠ 既存の道中(`attach.smoke.spec.ts`)には載せられない ── あちらは
      //    **添付の file** を相手にしており、こちらは**本文だけで作った表**なので、
      //    相手そのものが違う(添付を 1 つも作らないことが、この動線の前提である)。
      //    ⚠ 起動を 1 つ増やした(492 → 493/500)
    // ⚠ 2026-09-20(#1017 段⓪): 目次の spec 1 本 → 501 → 502
    // ⚠ 2026-09-21(#1017 段④a): コレクション面の spec(test 1 本、起動 1 回)→ 502 → 503
    // ⚠ 2026-09-21(設計 doc §7、段②a): メッセージの spec 1 本(test 1 件) → 502 → 503
    // ⚠ 段④a と段②a で 502 → 504
    // ⚠ 2026-09-21(#1017 段④b): アーカイブの末尾の spec(test 1 本、起動 1 回)→ 504 → 505
    // ⚠ 2026-09-25(#1042 段⑨): `organize.smoke.spec.ts` に一覧タブの ↑↓ / Enter /
    //    絞り込みの ↓ と、Escape の 2 段決着(面が先・ノートが後)を通す 1 本
    //    → 505 → 506。⚠ 起動は増やしていない ── 面の Escape 決着は同じ台の
    //    末尾に相乗りさせた(smoke-budget が 498/500 で残りが薄いため)。
    // ⚠ 2026-09-26(#1044 段2): `context-menu.smoke.spec.ts` に「見出しの
    //    『この章を編集する』→ 打つ → 別のノートを選ぶと聞かれる → 保存で
    //    履歴が動く」を通す 1 本 → 506 → 507。既存の道中(見出しを畳む test)には
    //    載せられない ── あちらは 1 ノートだけの物語で、こちらは**移る先の
    //    ノートが要る**(物語そのものが違う)。起動を 1 つ増やした。
    // 🔴 2026-09-26(#1044 段2 2巡目の修理、R3): **この pin 自体が実測とずれていた**
    //    ── 同じ commit(4cef044)が「章の欄(390 幅)」describe に test を**もう 1 本**
    //    足していたのに、上のコメントは 1 本しか数えていなかった(実測 508、pin は
    //    507)。507 → 508(数え漏れの訂正)。
    // ⚠ 2026-09-26(#1044 段2 2巡目の修理、R8): 40 行を超える章を開いても
    //    scrollTop が 0(見出しが見える)ことを見る 1 本を足した → 508 → 509。
    //    🔴 ここでしか見えない層:happy-dom は layout を持たないので折り返し・
    //    実際の scroll 位置は測れない ── 本物の版面で「上限に当たったときの
    //    scrollTop」を見るのはここでしか出来ない。既存の道中には載せられない
    //    (道中は 45 行の章を作っておらず、上限に当たらない)。
    // ⚠ 2026-09-26(#1044 段2 2巡目の修理、R9): 見出しに乗せて取っ手を浮かせた
    //    まま章を開き、①取っ手が箱に重なって残らない ②箱の左右端が段落と揃う、
    //    の 2 つを 1 本で通した → 509 → 510。🔴 ここでしか見えない層:本物の
    //    `pointerover` で取っ手が本物の座標に浮くこと・DOM 削除後もそこに
    //    残ること・段落との左右端の揃いは、happy-dom の合成 layout では言えない。
    //    既存の道中には載せられない(道中は取っ手を出す手順を経ていない)。
    // ⚠ 2026-09-26(#1044 段2 3巡目の修理、S2): `context-menu.smoke.spec.ts` に
    //    「45 行の章は見出しもボタンも画面に収まり箱の中でスクロールする / 4 行の
    //    章は内側スクロール無し」1 本(45 行の本命と 4 行の対照群を、起動 1 回の中で
    //    別ノートとして続けて確かめる ── smoke 起動予算(#820)を動かさないため)
    //    → 510 → 511。🔴 ここでしか見えない層:`getBoundingClientRect` /
    //    `elementFromPoint` / `scrollHeight` は happy-dom に無いので、「見出しが
    //    帯に隠れていないか」「ボタンが画面内で押せるか」「箱の中でスクロール
    //    しているか」は本物の版面でしか言えない。既存の道中(R8 の「40 行を
    //    超える章」)には載せられない ── あちらは `scrollTop` だけを見て
    //    viewport の座標を測っていないので、別の主張(1 test = 1 主張)になる。
    // ⚠ 2026-09-29(#1139): 長大なコードブロックの折りたたみとワンクリック展開の
    //    smoke 検証は、既存の `fence-render.smoke.spec.ts` の道中に assert を足した
    //    ため、boot budget(#820)を守り test 本数・起動回数は増やさず 512 を維持。
    // ⚠ 2026-10-01(#813 段③): `layout.smoke.spec.ts` の「絞り込みを戻したとき、行は作り直
    //    されない」1 本を**消した** → 512 → 511。🔑 消した理由:それは**一覧の描画器**の
    //    仕組み(行ノードを `lid` で使い回す差分描画)を見ていた test で、一覧タブと一緒に
    //    その仕組みが無くなった(フォルダの表は丸ごと組み直す設計 ── 組み直しの前後で
    //    焦点を持ち越すことは `filer-view.test.ts` が見る)。守る対象が消えたので、移さずに消した。
    // ⚠ 2026-10-02(#215 段①②): `launched-md.smoke.spec.ts` に「PC のタブ: 選ぶ → 並ぶ → 押すと取り込んで
    //    開く」1 本を足した → 511 → 512。🔴 ここでしか見えない層:本物の `main.ts` の配線(押し口 →
    //    `LocalFolder` → 既存の取り込みの口 → 中央に開く / 元ファイルへ書き戻す押し所の有無 / 同じ file を
    //    2 回押しても増えない)は unit からは届かない。既存の道中には載せられない ── あの spec は
    //    `launchQueue` を差す物語で、こちらは `showDirectoryPicker` を差して**別の入口**から入る。
    //    起動の予算(#820)は 503 → 504(残り 0)で、予算の数字は動かしていない。
    // ⚠ 2026-10-02(#275 段①): `pdf-reader.smoke.spec.ts`(新設・test 1 本・起動 1 回)→ 512 → 513。
    //    既存の道中には載せられない(`scripts/smoke-budget.mjs` の 505 の行を参照)。起動の予算は 504 → 505。
    // ⚠ 2026-10-03(#1228 段 2): `office-entry.smoke.spec.ts` に 1 本足した → 513 → 514。🔴 ここでしか見えない層:
    //    控え(影)があるときの「押す → 確認が出る(窓はまだ開かない)→ 選ぶ → 窓が開く / 控えが消える」は、本物の
    //    `window.open` と OPFS の実体を通る(happy-dom には両方無い)。⚠ 起動が 2 つ増える(`smoke-budget.mjs` に理由)
    // ⚠ 2026-10-07(#1407 段①): `webmcp.smoke.spec.ts`(新設・test 1 本・起動 3 回)→ 514 → 515。
    //    既存の道中には載せられない(`scripts/smoke-budget.mjs` の 509 の行を参照)。起動の予算は 507 → 509。
    // ⚠ 2026-10-11(#1525): `read-position-diagrams.smoke.spec.ts`(新設・test 1 本(図あり / なしの 2 件に展開)・起動 1 つ)→ 515 → 516。
    //    既存の道中には載せられない(`scripts/smoke-budget.mjs` の 510 の行を参照)。起動の予算は 509 → 510。
    // ⚠ 2026-10-11(#1386): `theme-boot.smoke.spec.ts` に 1 本足した(OS に合わせる)→ 516 → 517。起動の予算は 510 → 511。
    // ⚠ 2026-10-11(#1387): `print.smoke.spec.ts` に 1 本足した(暗い配色で刷る)→ 517 → 518。起動の予算は 511 → 512。
    // ⚠ 2026-10-11(#1376): `draft-recovery.smoke.spec.ts`(新設・test 4 本・起動 9 回)→ 518 → 522(戻す / 消す / ライブエディタ / IndexedDB の 20 件)。
    //    既存の道中には載せられない(`scripts/smoke-budget.mjs` の 516 の行を参照)。起動の予算は → 518。
    // ⚠ 2026-10-11(#683 段③): `image-draw.smoke.spec.ts`(新設・test 1 本・起動 1 つ)→ 522 → 523。起動の予算は 518 → 519(`scripts/smoke-budget.mjs` に理由)。
    // ⚠ 2026-10-11(#683 段②b-1): `media-capture.smoke.spec.ts` に 1 本足した(画面収録の前後を削る)→ 523 → 524。起動の予算は 519 → 520。
    // ⚠ 2026-10-11(#683 段②b-2): `media-capture.smoke.spec.ts` の上の 1 本を押した所ぴったりの道へ作り替え、WebCodecs を消した起動の 1 本を足した → 524 → 525。
    //    起動の予算は 520 のまま(字面で数えるので、同じ録画の段取り `recordScreenForTrim` を通る 2 本目は数に出ない。`scripts/smoke-budget.mjs` に理由)。
    //
    // ⚠ 2026-10-11(#1467): `mermaid.smoke.spec.ts` に 1 本足した(打っている間は画面の外の図を先読みしない)→ 525 → 526。起動の予算は 520 → 521。
    //    既存の道中には載せられない(`scripts/smoke-budget.mjs` に理由)。
    // ⚠ 2026-10-11(#1407 段⑥): `webmcp.smoke.spec.ts` に 1 本足した(組み込み先のページの AI)→ 526 → 527。起動の予算は 521 → 522(`scripts/smoke-budget.mjs` に理由)。
    // ⚠ 2026-10-12(#1467 段 6): `long-note.smoke.spec.ts` を 1 本足した(5,000 行超のノートだけ画面の外を飛ばす)→ 527 → 528。起動の予算は 522 → 523(`scripts/smoke-budget.mjs` に理由)。
    // ⚠ 2026-10-12(#855 Q1/Q2): `schedule.smoke.spec.ts` に 1 本足した(予定の「月」と「印刷」)→ 528 → 529。起動の予算は 523 → 524(`scripts/smoke-budget.mjs` に理由)。
    // ⚠ 2026-10-14(#1728): `draft-recovery.smoke.spec.ts` に 1 本足した(章の欄に打った字を開き直して戻す)→ 529 → 530。起動の予算は 524 → 526(`scripts/smoke-budget.mjs` に理由)。
    // ⚠ 2026-10-17(#1163 依頼 50-3 / 90-3): `media-capture.smoke.spec.ts` に 1 本足した(1 分を超えた録音の確認。最初の 1 本が 30 秒の枠を超えたため分けた)
    // ⚠ 2026-10-17(台帳 #1852 束 L2、依頼 96-1 A): `help-announce.smoke.spec.ts` に 1 本足した(初めて開いた端末にはお知らせを出さない)→ 531 → 532。起動の予算は 530 → 531(`scripts/smoke-budget.mjs` に理由)。
    // ⚠ 2026-10-18(#1884): `dual-filer.smoke.spec.ts` に 1 本足した(多数を 2 ペインで一度に移して元に戻す・メインスレッドの止まり)→ 532 → 533。起動の予算は 560 のまま(残り 27)。
    // ⚠ 2026-10-18(依頼 163 ③): `live-editor.smoke.spec.ts` に 1 本足した(Ctrl+F でノートの中を探す欄・ライブエディタ/読む面/狭い幅)→ 533 → 534。
    // ⚠ 2026-10-25(#215 #432): `launched-md.smoke.spec.ts` に 1 本足した(PC タブの階層の記憶・Office の行は押した直後に窓が開く・やめるで窓が閉じる・保存は元の handle かダウンロード)→ 534 → 535。起動の予算は 560 のまま(残り 24)。
    // ⚠ 2026-10-25(#1589 の根治): `portable-html.smoke.spec.ts` に 1 本足した(足した直後に閉じても、日誌から戻る)→ 535 → 536。
    // ⚠ 2026-10-25(#281 ① / #277 / #683 ①): `builtin-apps.smoke.spec.ts`(新設・test 3 本)→ 536 → 539。
    // ⚠ 2026-10-25(#528): `mermaid.smoke.spec.ts` に 1 本足した(plotly は PNG の img / React は隔離した枠の中で動き、外へは出ない)→ 539 → 540。
    //    🔴 ここでしか見えない:plotly.js を実際に動かして PNG になるか / 枠の中で React が動いて押すと数が増え Tailwind が効くか / CSP が外部画像の要求を止めるかは、実ブラウザだけ
    // ⚠ 2026-10-25(#1038 A2): `portable-html.smoke.spec.ts` に 1 本足した(選んだ N 件だけの PKC3 入り HTML を書き出す → `file://` で開く → 選んだ題名だけ → 編集して保存 → 取り込み直す)→ 544 → 545。
    // ⚠ 2026-10-26(#1449 / #1450 / #426 段②): `inline-complete.smoke.spec.ts`(新設・2 本)→ 545 → 547。
    // ⚠ 2026-10-26(#1456 / #1223 / #677 / #1459): `form-input.smoke.spec.ts`(新設・1 本)と既存の道中に 3 本 → 547 → 551。
    // ⚠ 2026-10-26(#1233): `builtin-apps.smoke.spec.ts` に 1 本足した(テキスト整形 ── 貼る → 整え方を押す → 右に結果 → 新しいノートにすると本物の一覧に載る)→ 551 → 552。起動の予算は 560 のまま。
    //    🔴 ここでしか見えない:押された整え方が本物の CSS で見分けられる(地の色が変わる)/ 左右の欄が並んで押せる所に在る / 実ブラウザの打鍵が input の経路で届く。
    // ⚠ 2026-10-26(#1230): `builtin-apps.smoke.spec.ts` に 1 本足した(計算スクラッチパッド ── 書くと各行の右に結果が同じ高さで並ぶ / 値を直すと下も変わる / 読み込み直しても式が戻る / ノートにすると本物の一覧に載る)→ 552 → 553。起動の予算は 560 のまま。
    //    🔴 ここでしか見えない:左の欄の行と右の結果の行が実座標で揃う(折り返さない欄 + 固定の高さ)/ 実ブラウザの再読み込みをまたいだ localStorage の覚え。
    // ⚠ 2026-10-26(#1231): `builtin-apps.smoke.spec.ts` に 1 本足した(差分マージ ── 2 つのノートを選ぶ → ちがいが左右に並ぶ → 取り込む / 取り消す → 保存すると本物の保存先が変わる)→ 553 → 554。起動の予算は 560 のまま。
    //    🔴 ここでしか見えない:左右の升が実座標で同じ行に並ぶ / 実ブラウザの <select> の選びが change で届く / 保存した本文を worker から読み直して変わっている。
    // ⚠ 2026-10-26(#300): `builtin-apps.smoke.spec.ts` に 1 本足した(集計と PC ── アプリの一覧のタイルを押すと別ウィンドウが開き、`view=` の画面が本物に描かれる)→ 554 → 555。起動の予算は 560 のまま。
    //    🔴 ここでしか見えない:実ブラウザの `window.open`(popup イベント)で 2 枚目が開く / 開いた窓が `#pkc?view=` を読んで面を描く。
    // ⚠ 2026-10-26(#1441 / #1439 / #283 / #1455 / #1448): `structure.smoke.spec.ts`(新設・4 本)→ 555 → 559。
    // ⚠ 2026-10-27(#1448): `structure.smoke.spec.ts` に 1 本足した(ポップアップが止められたら左の「手書き」タブに描いて保存 → 板に置かれる)→ 559 → 560。
    // ⚠ 2026-10-27: 束 V(#1380 #475、+4 件)が先に main へ入ったので合流後は 564(束 A 後 555 + V 4 + T 5)。
    // ⚠ 2026-10-29(#274 / #241): `builtin-apps.smoke.spec.ts` に 2 本足した(コマンドシェル ── 打って結果・移す・作る・履歴・補完・左のタブ / 2 ペインのコマンドライン)→ 564 → 566。
    //    🔴 ここでしか見えない:実キーの Enter / ↑ / Tab が欄に届く / 実マウスで履歴・候補が押せる / 保存の経路まで届く / 左のタブと窓で同じ履歴。
    // ⚠ 2026-10-29(#274 レビュー対応): 2 ペインのコマンドラインの確認をシェルの smoke の続きへ載せ(−1)、畳まれた「シェル」のタブの確認を
    //    既存のタブの幅の掃引へ載せた(新しい test なし)→ 566 → 565。
    // ⚠ 2026-10-29: 束 X2(#1087 / #1455、`left-list-sync.smoke.spec.ts` 新設 2 本)が先に main へ入ったので合流後は 567(564 + X2 2 + シェル 1)。
    //    ⚠ 2026-11-03: `clickReal` が disabled を待つ回帰(`helpers-reachable`)を 1 件足した → 567 → 568。
    //    ⚠ 2026-11-20(#1985 項目 2): `media-capture.smoke.spec.ts` に 1 本足した(録音の途中でタブが落ちても開き直すと復元できる)→ 568 → 569。
    //    ⚠ 2026-11-20(#1985 項目 1): `media-capture.smoke.spec.ts` に 1 本足した(編集中に止めた録音は、編集を終えると途中保存から入る)→ 569 → 570。
    //    ⚠ 2026-11-20(#1982 段 4): `note-label.smoke.spec.ts` を新設(2 本)→ 570 → 572。
    //    ⚠ 2026-11-21(#1982 段 5-3): `note-tabs.smoke.spec.ts` を新設(1 本)→ 572 → 573。
    //    ⚠ 2026-11-21(#1982 段 5-4): 同 spec に 1 本足した(中クリック・キー・右クリックのタブ操作)→ 573 → 574。
    //    ⚠ 2026-11-21(#1982 段 5-5): 同 spec に 1 本足した(右クリックを閉じてもタブが残る・2 ペイン中の灰色・スマホ幅のメニュー)→ 574 → 575。
    // ⚠ 2026-11-21(#1982 段 6): `context-menu.smoke.spec.ts` に「開く動きの最中でも項目が押せる」「reduced-motion では動かない」で +2 件(file は 117 のまま)。575 → 577。
    // ⚠ 2026-11-21(#2001 段 2): `append-ui.smoke.spec.ts` に「追記欄の Tab の出口」で +1 件(file は 117 のまま)。577 → 578。
    // ⚠ 2026-11-21(#2001 段 4): `current-line.smoke.spec.ts` を新設(1 本)。578 → 579。
    // ⚠ 2026-11-21(#2002 段 2): `form-input.smoke.spec.ts` に 1 本足した(サンプルから作った記録のノートで表に追加)。579 → 580。
    // ⚠ 2026-11-22(#2000 段 3): `sync-folder.smoke.spec.ts` を新設(2 本)。580 → 582。
    // ⚠ 2026-11-22(#1982 A4): `crumb-path.smoke.spec.ts` を新設(2 本)。600 → 602。
    // ⚠ 2026-11-22(#1982 A3): `tooltip.smoke.spec.ts` を新設(2 本)。602 → 604。
    // ⚠ 2026-11-22(#1982 A3 レビュー): `tooltip.smoke.spec.ts` に showModal のダイアログ内の 1 件。604 → 605。
    // ⚠ 2026-11-23(B1): `log-card.smoke.spec.ts` を新設(2 本)。605 → 607。
    // ⚠ 2026-11-23(B1 レビュー): 同 spec に 4 本(見出しの印と各種の塊 / 新しい順 / 空の目次カード / スマホ幅)。607 → 611。
    // ⚠ 2026-11-23(B2): `neon-glow.smoke.spec.ts` を新設(1 本)。611 → 612。
    // ⚠ 2026-11-23(メッセージの入口 + 簡易履歴 + 消せる浮き札): `message-popover.smoke.spec.ts` を新設(5 本)。614 → 619。
    // ⚠ 2026-11-23(#1442 段①): builtin-apps に別ウィンドウの骨組みを 1 本。619 → 620。
    // ⚠ 2026-11-23(#1442 段②): `sql-panes.smoke.spec.ts` 3 本。620 → 623。
    // ⚠ 2026-11-24(#2000 段 4b-B): `sync-s3.smoke.spec.ts` に暗号化キーの置き方(開き直し・開くたびに入れる)を 1 本。623 → 624。
    // ⚠ 2026-11-24(Stage 2 PR-1): `neon-perf.smoke.spec.ts`(600 コマ計測の対照群・1 本)と `visual-audit.smoke.spec.ts`(12 画面の撮影台帳・2 本)を新設。624 → 627(file 131 → 133)。
    // ⚠ 2026-11-24(Stage 2 PR-2): `neon-glow.smoke.spec.ts` に 2 本(本文のブロック・入力欄の縁の画素 / キーボードのフォーカスの静止線)。627 → 629。
    // ⚠ 2026-11-24(Stage 2 PR-3): `stage2-pr3.smoke.spec.ts` を新設(8 本)と `manual-window.smoke.spec.ts` に別ウィンドウのマニュアルの検索 1 本。629 → 636(幅違いの繰り返しの 2 本は表に数える)。
    // ⚠ 2026-11-24(Stage 2 PR-3 レビュー): `stage2-pr3.smoke.spec.ts` に 2 本(スマホ幅の ER 図 / ヘルプの塗りの後始末)。636 → 638。
    // ⚠ 2026-11-24(Stage 3 PR-1 / #1442): `builtin-apps.smoke.spec.ts` に 2 本(広い別ウィンドウの連絡先・時間・録ったもの・予定表の配置 / グラフ・PC・シェル)。638 → 640。
    // ⚠ 2026-11-24(#1442 S3-2): `toolbar-fold.smoke.spec.ts` を**新設**(+5 件)。640 → 645。
    // ⚠ 2026-11-25(アクセントとネオンのズレ): `neon-glow.smoke.spec.ts` に「アクセントの色にネオンが付いていく」を +1 件。645 → 646。
    // ⚠ 2026-11-25(Stage 4): `code-badge-gap.smoke.spec.ts` を新設(マウス / 指の端末を 1 つの `test(` のループで回す = 字面で +1 件)。646 → 647。
    // ⚠ 2026-11-26(#2066 段 5-B): `sync-selective.smoke.spec.ts` 1 件 → 647 → 648
    // ⚠ 2026-11-26(v4.0 Phase 1 / PR-03): `page-layout.smoke.spec.ts` を新設(+3 件)。648 → 651。
    // ⚠ 2026-11-26(v4.0 Phase 1 / PR-04): `word-format.smoke.spec.ts` を新設(+2 件 ── 2 ペインの道中 / 1 画面編集)。651 → 653。
    // ⚠ 2026-11-26(v4.0 Phase 1 / PR-05): `rich-editor.smoke.spec.ts` を新設(+2 件 ── フラグ ON の道中 / フラグ OFF)。653 → 655。
    // ⚠ 2026-11-26(v4.0 Phase 2 / PR-07): `widget-bridge.smoke.spec.ts` を新設(+1 件 ── 保存・編集・配色・初期化・状態なしの枠の道中)。655 → 656。
    // ⚠ 2026-11-26(v4.0 Phase 2 / PR-09): `canvas-board.smoke.spec.ts` を新設(+1 件 ── 切替・ズーム・パン・倍率の割り戻し・負の位置・通常表示の道中)。656 → 657。
    // ⚠ 2026-11-26(v4.0 Phase 3 / PR-12): `viewer-3d.smoke.spec.ts` を新設(+2 件 ── 3D の無いノート → 外部 URL → 3D の図の道中 1 本と、STL の添付 1 本)。657 → 659。
    // ⚠ 2026-11-26(v4.0 Phase 3 / PR-13): `graph-gpu.smoke.spec.ts` を新設(+1 件 ── 通常 → 大規模 → 3D → 通常 → 大規模の道中 1 本)。659 → 660。
    // ⚠ 2026-12-26(#2317 Q-024 の直し残し): `dual-filer.smoke.spec.ts` に断られた移動の札の 1 件を足した。660 → 661。
    // ⚠ 2026-12-29(改善ループ): `phone.smoke.spec.ts` に日付のノートで目次の「閉じる」が 2 段目のバーに隠れない 1 件を足した。661 → 662。
    ).toBe(662);
  });
});

describe('\u{1f534} 生成物を追跡しない(2026-08-29)', () => {
  /**
   * \u{1f534} **`5cafa46` で `__pycache__/*.pyc` が 13 file 混入していた。**
   *
   * ⚠ `.gitignore` にも無かったので、**patch script を 1 度動かすだけで作業ツリーが
   * 汚れる**状態だった ── `git status` に常に出るので、
   * **本物の変更が雑音に埋もれる**(CLAUDE.md §9「自分と他人のツリーを壊さない」)。
   *
   * \u{1f511} **等値で 0 件を pin する**(「増えていない」ではなく「1 件も無い」)──
   * 件数で見ると、同じ数だけ別の生成物が入っても緑になる。
   */
  it('\u{1f534} Python の中間生成物(__pycache__ / *.pyc)が 1 件も追跡されていない', () => {
    const tracked = execFileSync('git', ['ls-files'], {
      encoding: 'utf-8',
      // ⚠ 子プロセスの stdio は明示する(#558)
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .split('\n')
      .filter(Boolean);
    // 空振り防止 ── `git ls-files` が空を返したら、この検査は何も見ていない
    expect(tracked.length, 'git ls-files が空(この検査は何も見ていない)').toBeGreaterThan(100);
    const junk = tracked.filter((p) => p.includes('__pycache__/') || p.endsWith('.pyc'));
    expect(
      junk,
      '中間生成物が commit されている ── .gitignore に入れて git rm -r --cached すること',
    ).toEqual([]);
  });
});

/**
 * \u{1f534} **起動より前に配色を当てる inline script**(#718)。
 *
 * ## なぜ「写し」を許して、その代わり検査を置くのか
 *
 * 焼いたマニュアル(`features/help/manual-page.ts` の `themeBootScript`)は同じ倒し方を
 * **`tokens.css` から生成**しているので写しを持たない。⚠ `index.html` は vite が
 * そのまま配る**素の HTML** なので生成の口が無く、配色の id と保存の鍵は
 * `theme.ts` の写しになる。
 *
 * \u{1f511} **写しは、機械が突き合わせている所にだけ置いてよい**(CLAUDE.md §7)。
 * ⚠ ずれたときの症状は「**その配色を選んだ人だけ、起動の一瞬だけ違う色**」なので、
 *   人の目には永久に見つからない。
 */
describe('\u{1f534} 起動より前に配色を当てる(#718)', () => {
  /** `<head>` の inline script の中身。⚠ **1 本しか無いこと**も併せて見る。 */
  const bootScript = (): string => {
    const found = [...readFileSync('index.html', 'utf-8').matchAll(/<script>([\s\S]*?)<\/script>/g)]
      .map((m) => m[1]!);
    expect(found.length, 'index.html の inline script が 1 本ではない').toBe(1);
    return found[0]!;
  };

  it('\u{1f534} 保存の鍵と OS の問い合わせを、字で持っている', () => {
    const s = bootScript();
    // ⚠ 鍵は `theme.ts` の正本と**等値**で突き合わせる(字を書き写さない)
    expect(s, '保存の鍵が theme.ts と違う').toContain(`'${THEME_STORAGE_KEY}'`);
    expect(s, 'OS の配色を見ていない').toContain('prefers-color-scheme: dark');
    expect(s, '属性を立てていない').toContain("setAttribute('data-pkc-theme'");
  });

  /**
   * \u{1f534} **読むだけで書かない**(`theme.ts` の M-7)── ここで保存すると
   *   「一度も選んでいないのに初回起動時の OS 設定で固定される」が再発する。
   * ⚠ その壊れ方は **OS の設定を戻した日にしか現れない**ので、smoke では捕まらない。
   */
  it('\u{1f534} 読むだけで、保存しない', () => {
    expect(bootScript(), 'inline script が localStorage へ書いている').not.toContain('setItem');
  });

  it('\u{1f534} 受ける配色の id が、theme.ts の一覧と 1 対 1', () => {
    const list = /var ok = \[([\s\S]*?)\];/.exec(bootScript())?.[1] ?? '';
    const ids = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    // 空振り防止 ── 取り出しに失敗したら 0 件になり、下の比較が「両方空」で通る
    expect(ids.length, '配色の id を 1 件も取り出せていない').toBeGreaterThan(0);
    expect([...ids].sort()).toEqual(THEMES.map((t) => t.id).sort());
  });

  /**
   * \u{1f534} **答えが `initialTheme()` と一致する**(字面ではなく**振る舞い**で見る)。
   *
   * ⚠ 上の 3 つは全部**字面**の検査なので、「それらしい字が在るのに答えが違う」を
   *   見られない(CLAUDE.md §1「期待値は別の観測から作る」)。
   * \u{1f511} だから script をそのまま走らせて、**実装の `initialTheme()` と突き合わせる**。
   */
  it('\u{1f534} 走らせた答えが initialTheme() と一致する(保存あり / 無し / 壊れた値)', () => {
    const run = (stored: string | null, prefersDark: boolean): string => {
      const attrs = new Map<string, string>();
      const doc = {
        documentElement: {
          setAttribute: (k: string, v: string) => void attrs.set(k, v),
        },
      };
      const store = new Map<string, string>();
      if (stored !== null) store.set(THEME_STORAGE_KEY, stored);
      new Function('localStorage', 'matchMedia', 'document', bootScript())(
        { getItem: (k: string) => store.get(k) ?? null },
        (q: string) => ({ matches: prefersDark && q.includes('dark') }),
        doc,
      );
      return attrs.get('data-pkc-theme') ?? '';
    };
    for (const prefersDark of [true, false]) {
      // ① 保存が無い ② 選んである ③ 壊れた値(= 知らない配色)
      expect(run(null, prefersDark)).toBe(initialTheme(prefersDark));
      expect(run('solarized', prefersDark)).toBe('solarized');
      expect(run('nosuchtheme', prefersDark)).toBe(initialTheme(prefersDark));
      expect(run('auto', prefersDark)).toBe(resolveTheme('auto', prefersDark));
    }
  });

  /**
   * 🔴 **明暗(`data-pkc-tone`)とアクセント(`data-pkc-accent`)も先に立てる**(#1982 段 4)── 起動後に当てると、
   *   選んだアクセントの人にだけ既定色が 1 コマ出る。暗い配色の一覧とアクセントの id は `theme.ts` /
   *   `appearance-choice.ts` の写しなので、全配色・全アクセントを**走らせて**実装と突き合わせる。
   */
  it('🔴 走らせた tone / accent が applyTheme / applyAccent と一致する(全配色・全アクセント・壊れた値)', () => {
    const run = (theme: string, accent: string | null): Map<string, string> => {
      const attrs = new Map<string, string>();
      const doc = { documentElement: { setAttribute: (k: string, v: string) => void attrs.set(k, v) } };
      const store = new Map<string, string>([[THEME_STORAGE_KEY, theme]]);
      if (accent !== null) store.set(ACCENT_STORAGE_KEY, accent);
      new Function('localStorage', 'matchMedia', 'document', bootScript())(
        { getItem: (k: string) => store.get(k) ?? null },
        () => ({ matches: false }),
        doc,
      );
      return attrs;
    };
    expect(THEMES.some((t) => t.dark === true), '前提: 暗い配色が無い').toBe(true);
    for (const t of THEMES) {
      expect(run(t.id, null).get('data-pkc-tone'), `${t.id} の tone`).toBe(t.dark === true ? 'dark' : 'light');
    }
    const accents = ACCENTS.filter((a) => a.id !== 'theme');
    expect(accents.length, '前提: アクセントが無い').toBeGreaterThan(0);
    for (const a of accents) expect(run('light', a.id).get('data-pkc-accent'), `${a.id} の accent`).toBe(a.id);
    // 既定(配色どおり)・壊れた値・保存なしでは属性を立てない
    for (const none of ['theme', 'nosuch', null]) expect(run('light', none).has('data-pkc-accent')).toBe(false);
  });
});

describe('\u{1f534} 手元の commit が main に載らないための hook', () => {
  /**
   * \u{1f534} **2026-09-12 に指定 branch を外して main へ 2 commit 直に積んだ。**
   * 経緯に判断は無い \u2500\u2500 PR を squash merge して main へ checkout し、同期した
   * **そのまま**次の実装に入った(commit 15:06 / 15:09、branch を戻したのは 15:10)。
   * \u{1f511} つまり危ないのは「作業の開始」ではなく **merge の直後**である。
   *
   * \u26a0 「気をつける」は 3 か所目の文言になるだけなので、**hook に断らせる**。
   * \u26a0 ただし hook は**置いただけでは動かない**(`core.hooksPath` が要る)し、
   * **常に断る hook** も同じ緑を返すので、断る側・**断らない側(対照群)**・抜け道の
   * 3 方向を**実際に走らせて**見る。
   */
  const HOOK = '.githooks/pre-commit';
  /**
   * \u26a0 **これは hook の「中身」を見るだけで、「掛かっていること」は見ていない。**
   * \u{1f534} 1 稿目はここが緑なのに**本物の commit は素通りした** \u2500\u2500 掛け方が
   * `core.hooksPath .githooks`(= 作業ツリーの中)で、`git checkout main` すると
   * hook ごと消えていたためである。掛け方のほうは下の「入れる script」で見る。
   */
  const run = (branch: string, allow?: string): { code: number; err: string } => {
    const extra = allow === undefined ? {} : { PKC3_ALLOW_MAIN_COMMIT: allow };
    const res = spawnSync('sh', [HOOK], {
      encoding: 'utf8',
      // \u26a0 同じ file の上の検査が要求している(子の stderr を画面へ漏らさない)
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PKC3_HOOK_BRANCH: branch, ...extra },
    });
    return { code: res.status ?? -1, err: res.stderr };
  };

  it('hook が在って、実行ビットが立っている', () => {
    const st = statSync(HOOK);
    expect(st.isFile()).toBe(true);
    // \u26a0 実行ビットが無いと git は**黙って飛ばす**(赤も警告も出ない)
    expect(st.mode % 0o1000 & 0o111).not.toBe(0);
  });

  it('\u{1f534} main / master の上では断る(理由と、禁止が解ける条件を言う)', () => {
    for (const branch of ['main', 'master']) {
      const { code, err } = run(branch);
      expect(code).toBe(1);
      expect(err).toContain(branch);
      // \u{1f511} 「この禁止が解ける条件」を画面に出す(出さない禁止は「できない」と読まれる)
      expect(err).toContain('PKC3_ALLOW_MAIN_COMMIT=1');
    }
  });

  it('\u26a0 対照群 \u2500\u2500 指定 branch の上では通る(常に断る hook を合格と読まないため)', () => {
    expect(run('claude/trusting-knuth-sctnu5').code).toBe(0);
    expect(run('claude/whatever-branch').code).toBe(0);
  });

  it('\u{1f511} 抜け道は効く(塞ぐのは惰性であって、必要な操作ではない)', () => {
    const { code, err } = run('main', '1');
    expect(code).toBe(0);
    expect(err).toContain('PKC3_ALLOW_MAIN_COMMIT=1');
  });

  it('\u{1f534} 入れる script が、作業ツリーの外へ写す(写した物が本当に断る)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pkc3-hooks-'));
    const res = spawnSync('node', ['scripts/install-hooks.mjs', '--dir', dir, '--quiet'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(res.status).toBe(0);
    const dest = join(dir, 'pre-commit');
    // \u{1f511} 写した物が原本と 1 byte も違わない(綴りを写し間違える経路を塞ぐ)
    expect(readFileSync(dest, 'utf8')).toBe(readFileSync(HOOK, 'utf8'));
    expect(statSync(dest).mode % 0o1000 & 0o111).not.toBe(0);
    // \u{1f534} **写した物**を走らせて、断る側と通す側の両方を見る
    const fire = (branch: string): number =>
      spawnSync('sh', [dest], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PKC3_HOOK_BRANCH: branch },
      }).status ?? -1;
    expect(fire('main')).toBe(1);
    expect(fire('claude/whatever-branch')).toBe(0);
  });

  it('\u{1f534} 捨て repo で、本物の `git commit` が main で断られる(掛け方ごと見る)', () => {
    /**
     * \u{1f534} **`--dir` を渡す上の test は、今日の欠陥を殺せない** \u2500\u2500 壊れていたのは
     * **写す先を決める所**(`core.hooksPath` を外す前に git へ聞いていた)で、
     * `--dir` はそこを通らない。だから **捨て repo を 1 個立てて、掛け方ごと**見る。
     * \u26a0 1 稿目の掛け方(hooksPath = 作業ツリーの中)を**わざと先に立てて**再現する。
     */
    const repo = mkdtempSync(join(tmpdir(), 'pkc3-hookrepo-'));
    const git = (...a: string[]): { code: number; out: string } => {
      const r = spawnSync('git', ['-C', repo, ...a], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { code: r.status ?? -1, out: r.stdout };
    };
    expect(git('init', '-q', '-b', 'main').code).toBe(0);
    git('config', 'user.email', 'zz@example.invalid');
    git('config', 'user.name', 'zz');
    mkdirSync(join(repo, '.githooks'), { recursive: true });
    copyFileSync(HOOK, join(repo, '.githooks', 'pre-commit'));
    git('config', 'core.hooksPath', '.githooks'); // \u26a0 1 稿目の掛け方

    const install = spawnSync('node', [resolve('scripts/install-hooks.mjs')], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(install.status).toBe(0);
    // \u{1f511} 写る先は **作業ツリーの外**(checkout で消えない場所)
    expect(statSync(join(repo, '.git', 'hooks', 'pre-commit')).isFile()).toBe(true);
    // \u{1f511} hooksPath が残っていると git はそこだけを見るので、外れていること
    expect(git('config', '--get', 'core.hooksPath').out.trim()).toBe('');

    // \u{1f534} ここが本物の経路 \u2500\u2500 git 自身に commit させる
    expect(git('commit', '--allow-empty', '-m', 'zz').code).toBe(1);
    expect(git('log', '--oneline').code).not.toBe(0); // 1 件も積まれていない(HEAD が無い)
    // \u26a0 対照群 \u2500\u2500 指定 branch では通る(常に断る hook を合格と読まないため)
    expect(git('checkout', '-q', '-b', 'claude/zz').code).toBe(0);
    expect(git('commit', '--allow-empty', '-m', 'zz').code).toBe(0);
  });

  it('\u26a0 掛け直しが忘れられない形になっている(npm が呼ぶ)', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    // \u{1f511} `npm ci` は箱を立て直したら必ず打つ命令なので、そこへ相乗りさせる
    expect(pkg.scripts.prepare).toContain('scripts/install-hooks.mjs');
  });

  it('\u{1f534} 掛け方の落とし穴が資産に残っている(core.hooksPath では動かない)', () => {
    const skill = readFileSync('.claude/skills/sandbox-hygiene/SKILL.md', 'utf8');
    expect(skill).toContain('node scripts/install-hooks.mjs');
    // \u26a0 「なぜ hooksPath では駄目か」が消えると、次に読む人が同じ掛け方へ戻る
    expect(skill).toContain('core.hooksPath');
    expect(readFileSync(HOOK, 'utf8')).toContain('core.hooksPath');
  });
});

/**
 * 🔴 **張った聞き耳を、畳むときに必ず外す**(#876、2026-09-13)。
 *
 * ## 何が起きていたか
 *
 * `bindActions` は `addEventListener` と `removeEventListener` を**手で 2 か所に
 * 並べて**いたので、⚠ **7 件が外されないまま残っていた**(`paste` と掴んで落とす 6 本)。
 * きっかけは改名の片側忘れ ── #875 で `scroll` の受け口を分けたとき、
 * **張る側だけ改名して外す側を忘れた**。
 *
 * ⚠ `removeEventListener` は**参照が一致しないと黙って何もしない** ── 例外も警告も出ない。
 * ⚠ しかも**いまの本番では畳む口を呼んでいない**ので、**画面には何も出ない**。
 *
 * ## だから並べるのをやめた
 *
 * 🔑 いまは `listen(target, type, handler, capture?)` が**張ると同時に外す手を作る**ので、
 * 外し忘れは**構造から消えた**(CLAUDE.md §7「規則を 1 つに寄せる」)。
 * 🔑 この門が見るのは**そこを迂回していないこと**である ── 迂回した瞬間、
 * 「手で 2 か所」が戻ってくる。
 */
describe('張った聞き耳を、畳むときに必ず外す(#876)', () => {
  it('🔴 `root` / 文書へ直に張らない(必ず `listen` を通す)', () => {
    const src = stripComments(readFileSync('src/adapter/ui/actions/binder.ts', 'utf-8'));

    // ⚠ 空振り防止 ── `listen` を 1 つも通していないなら、この門は何も見ていない
    const through = [...src.matchAll(/\blisten\(\s*(root|doc)\b/g)];
    expect(through.length, '`listen` を 1 つも通していない(走査が壊れている)').toBeGreaterThan(5);

    /**
     * 🔴 **直に張っている所は 0 件**。
     * ⚠ `root.ownerDocument.addEventListener` のような**間に何か挟む形**も拾う
     *   ── 頭を `root` / `doc` で留め、尻を `.addEventListener(` で留める。
     */
    const direct = [...src.matchAll(/\b(?:root|doc)[\w.]*\.addEventListener\(/g)].map((m) => m[0]);
    expect(
      direct,
      `畳む口を通らない聞き耳を張っている(外し忘れが戻る):\n${direct.join('\n')}`,
    ).toEqual([]);
  });

  /**
   * 🔴 **外し忘れは 0 件**(2026-09-13 に 7 → 0)。
   * ⚠ かつてここは**既知リスト**で 7 件を通していた ── `listen` へ寄せて空になったので、
   *   **空のまま等値で pin する**(「1 件も無い」を主張に変える)。
   */
  it('🔴 張った物と外す物が、1 件残らず対応している', () => {
    const src = stripComments(readFileSync('src/adapter/ui/actions/binder.ts', 'utf-8'));
    // ⚠ `listen` を通っていれば、張る = 外すは**同じ 1 行**が持つ(対応は構造で保証される)
    const added = new Set([...src.matchAll(/\blisten\(\s*(?:root|doc)[\w.]*,\s*'([a-z]+)',\s*([A-Za-z_$][\w$]*)/g)]
      .map((m) => `${m[1]!}:${m[2]!}`));
    expect(added.size, '張っている所が 1 つも見つからない(走査が壊れている)').toBeGreaterThan(5);
    // 🔑 畳む口が**記録した物を全部走らせる**形であることを、字で留める
    expect(src, '畳む口が、記録した物を走らせる形になっていない').toContain('for (const off of undo) off();');
  });
});
