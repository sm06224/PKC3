#!/usr/bin/env node
/**
 * ビルド生成物の検品(P7 段①)── I/O と CLI。規則は `dist-inspect.mjs`。
 *
 *   node scripts/check-dist.mjs product   # map が 1 つでもあれば落とす + 配信量の tripwire
 *   node scripts/check-dist.mjs dev       # map が 1 つも無ければ落とす(調査手段の喪失)
 *   node scripts/check-dist.mjs product --require-manual --require-precache-list
 *                                         # 焼きたての product(release / nightly)── manual.html と
 *                                         # precache.json の実在も要求する。
 *                                         # ⚠ 過去の zip を検品する経路には付けない
 *
 * 🔑 **2 段構え**。`tests/build-config.test.ts` は「config がそう書いてあるか」しか
 * 見ない ── plugin が map を足す・`--sourcemap` が渡る、といった経路は config を
 * 読んでも分からないので、**実物のファイル一覧と中身**をここで見る。
 *
 * ⚠ dev 側を「map が有ること」で縛るのが本体である。product 側だけを縛ると、
 * 事故で両方から map が消えたときに**誰も気づかない**(§5-2 の裁定は
 * 「product の配信量だけを捨てる。調査手段は失わない」)。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectDist, MANUAL_PAGE, PDF_DIR, PORTABLE_TEMPLATE } from './dist-inspect.mjs';

/**
 * 🔴 **旗は名指しで受け、知らない旗は使い方を出して落とす**(#648 💭)。
 * ⚠ 綴りを間違えた旗を黙って捨てると、「要求したつもり」で門が消える ── 呼び側が
 *   `--require-manaul` と打った日に、release が manual.html 無しで通る。
 */
const KNOWN_FLAGS = new Set([
  '--require-manual',
  '--require-precache-list',
  '--require-duckdb',
  '--require-pdf',
]);
const flags = process.argv.slice(2).filter((a) => a.startsWith('--'));
const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const unknownFlags = flags.filter((f) => !KNOWN_FLAGS.has(f));

/**
 * 検品する directory。既定は `dist/`。
 * ⚠ 第 2 引数で差し替えられる ── Pages は **release の成果物を展開したもの**を
 * 配るので(P7 段⑧)、`dist/` 以外を検品する必要がある。
 */
const DIST = positional[1]
  ? resolve(positional[1])
  : fileURLToPath(new URL('../dist', import.meta.url));

/**
 * 配る量の tripwire。KB。
 * ⚠ 段④ で SW の precache 対象になる量でもあるが、precache 自体はまだ無い
 * (`public/sw.js` は現状 pass-through)── いまは**配信量**の tripwire である。
 * 🔑 手違いの検出であって、サイズを守らせる規律ではない(PKC2 から継承)。
 * 通常増加で触れたら引き上げてよい ── 止めたいのは「重い dep の誤取込」
 * 「生成物の取り違え」という**桁の事故**である。
 *
 * 🔴 **2026-08-03 に 2400 → 6000 KB へ引き上げた**。mermaid(lazy 99 chunk)を
 * 入れたため。user 指示:「**配布サイズは気にしないで欲しい / 初回起動が遅くとも、
 * そこは許容 / その後の動作がメモリくったり、もっさりだと嫌なだけです**」──
 * **「重いから入れない」を判断理由にしてはならない**。測って報告すべきは
 * 配る量ではなく、継続使用の常駐メモリと操作の応答である。
 *
 * 🔴 **2026-08-22(#78)に 6000 → 6500 KB へ引き上げた**。markdown-it 15 が
 * **+17.5 KB**(5966.8 → 5984.3、同じ tree を両版でビルドして実測)で、
 * 残量が **15.7 KB** になった ── ここで放置すると**次の普通の PR が意味も無く
 * 落ちる**。上流の major 1 本ぶんの増加は「桁の事故」ではないので引き上げる
 * (user 指示 2026-08-03、不可侵)。
 * 🔑 引き上げ幅は「**mermaid / katex 級の誤取込は今も止まる**」を残す量にした ──
 * いまの実測に対して約 500 KB の余裕は、chunk 1 本の取り違え(数百 KB〜MB)を
 * 通さない。⚠ **撤廃はしない**。
 *
 * 🔴 **2026-08-28(#527)に 6500 → 7000 KB へ引き上げた**。実測 6478.4 KB で
 * 残量が **21.6 KB(0.3%)** になり、**次の普通の PR が意味も無く落ちる**手前だった
 * ── この日の増加は段組み・UML の雛形・別窓の拡大縮小といった**通常の実装**で、
 * 「桁の事故」ではない(user 指示 2026-08-28「**前から言ってるけど、予算はあくまで
 * 何かの手違いを検出するために設定してる。引き上げで問題ない**」)。
 * 🔑 余裕は再び約 500 KB ── **誤取込 1 本(数百 KB〜MB)は今も止まる**。
 *
 * 🔴 **2026-09-02(#645 段②)に 7000 → 7500 KB へ引き上げた**。マニュアルを
 * `manual.html` に焼いて配るようになり(**+334.9 KB**、実測)、残量が **116 KB(1.7%)**
 * になった ── これは「重い dep の誤取込」ではなく、user 要望(マニュアルを F5 で読み直せる /
 * 設定の配色が効く)の**通常の実装**である(user 指示 2026-08-28「予算はあくまで何かの
 * 手違いを検出するために設定してる。引き上げで問題ない」)。
 * 🔑 余裕は約 600 KB ── **誤取込 1 本(数百 KB〜MB)は今も止まる**。⚠ **撤廃はしない**。
 *
 * 🔴 **2026-09-06(#707)に 7500 → 8300 KB へ引き上げた**。数式(KaTeX)を入れたため。
 * 内訳は実測で **CSS 23.3 KB + 書体 woff2 19 本 250.2 KB**(JS は worker の塊なので
 * 数式を書くまで読み込まれない)。user 裁定 2026-09-06「入れる」。
 *
 * 🔴 **⚠ ここまでの版はこの行に「mermaid / katex 級の誤取込は今も止まる」と
 * 書いていた** ── katex を**止めるべき事故の例**として名指ししていたので、
 * そのままにすると**次に読む人が「止めたはずの物が入っている」と読む**。
 * 🔑 いま katex は**裁定済みの実装**である。誤取込の例として引くなら別の名前にする。
 *
 * 🔴 **そして「引き上げて通す」の前に、取り込みを直した** ── 素のまま入れると
 * KaTeX の `@font-face` が **woff2 / woff / ttf の 3 形式 59 file** を出し、
 * **読まれない woff と ttf が 797.6 KB**(実測)precache に載っていた。
 * `build/katex-woff2-plugin.ts` で woff2 だけに絞ってから引き上げている ──
 * ⚠ **cap を上げるのが先になると、誤取込がそのまま固定される**。
 * 🔑 余裕は約 500 KB ── **誤取込 1 本(数百 KB〜MB)は今も止まる**。
 *
 * 🔴 **2026-09-13(#856 段②)に 8300 → 8800 KB へ引き上げた** ── ⚠ 触ったからでは
 * なく、**余裕が無くなって tripwire でなくなっていた**からである。
 * 実測:段② が足したのは **+9.8 KB**(8265.7 → 8275.5)だが、それで残量は
 * **24.5 KB(0.3%)** になった ── この幅では**通常の実装が毎回ここで止まる**。
 * 🔴 それは user 指示 2026-08-28「**予算はあくまで何かの手違いを検出するために
 * 設定してる**」と逆で、**サイズを守らせる規律**になってしまっている。
 * 🔑 だから「約 500 KB の余裕」という、この file が繰り返し書いてきた形へ戻す
 *   ── **誤取込 1 本(数百 KB〜MB)は今も止まる**。⚠ **撤廃はしない**。
 *
 * 🔴 **2026-09-20(#1007 段①)に 8800 → 9300 KB へ引き上げた** ── 同じ理由である。
 * 実測:段① が足したのは **+2.2 KB**(8793.7 → 8795.9)だが、残量は
 * **4.1 KB(0.0%)** で、次の通常増加が必ずここで止まる幅だった。
 * 🔑 「約 500 KB の余裕」へ戻す ── **誤取込 1 本は今も止まる**。⚠ **撤廃はしない**。
 *
 * 🔴 **2026-10-02(#1003)に 9300 → 11500 KB へ引き上げた** ── 手違いの検出であって
 * サイズを守らせる規律ではない(user 指示 2026-08-03)。mermaid 12 の既定の配置
 * `elk` の chunk(1,456 KB / gzip 453 KB)が増えた分で、実測 10858 KB(約 600 KB の余裕)。
 * ⚠ **撤廃はしない**。
 *
 * 🔴 **2026-10-11(#275 段②-1b)に 11500 → 12000 KB へ引き上げた** ── 通常の増加である(誤取込ではない)。
 * ページの編集の窓の JS(`public/pdf/` 直下の 11 file。precache に載る)が約 40 KB 増え、実測 11494 KB /
 * 残量 6.1 KB(0.1%)だった。pdf-lib 本体(525 KB)は precache に載らず、別立ての `pdf/lib/` に入る。
 * ⚠ **撤廃はしない**(誤取込 1 本は今も止まる)。
 *
 * 🔴 **2026-10-13(#1605)に 12000 → 12500 KB へ引き上げた** ── 通常の増加である(誤取込ではない)。
 * 10-12 の夜に実測 11938.1 KB / 残量 61.9 KB(0.5%)。同じ日に足した PDF の結合・予定表の通知・
 * 長いノートの配置飛ばし・PKC3 入り HTML の取り込みの作り直しなど、precache に載る JS の通常増加。
 *
 * 🔴 **2026-10-17(#1621)に 12500 → 13000 KB へ引き上げた** ── 通常の増加である(誤取込ではない)。
 * #1621 の CI(dev)で実測 12501.0 KB / 1.0 KB 超過。同じ日に入った Gemini の回答どおりの実装
 * (PR #1842〜#1846)と、左のペインの「⋯」の JS / CSS の増加。重い dep は 1 本も足していない。
 *
 * 🔴 **2026-10-25(#528)に 13000 → 19000 KB へ引き上げた** ── 通常の増加である(誤取込ではない)。plotly の描画(`plotly.js-dist-min`
 * 4.8 MB の chunk)と、React の囲みを描く箱へ入れるランタイム(React + ReactDOM + sucrase 約 420 KB / Tailwind の browser build 約 280 KB)を
 * 足した分で、実測 18383.8 KB(約 600 KB の余裕)。どれも**要るまで読まない遅延 chunk**で、使わない人の常駐メモリには載らない。
 * ⚠ **撤廃はしない**(誤取込 1 本は今も止まる)。
 *
 * 🔴 **2026-10-25(#952 B1・#674)に 19000 → 24000 KB へ引き上げた** ── 通常の増加である(誤取込ではない)。声の仕上げ
 * (雑音を減らす・声と伴奏を分ける・話者を分ける)のワーカー chunk に、RNNoise の wasm とモデル(`@shiguredo/rnnoise-wasm`。
 * 実測 4827 KB。wasm を base64 で JS に抱える作り)が入る分で、実測 23247 KB。**使うときだけ起きる遅延ワーカー**で、
 * 使わない人の常駐メモリには載らない。⚠ **撤廃はしない**(誤取込 1 本は今も止まる)。
 *
 * 🔴 **2026-10-29(#674 / #949)に 24000 → 39000 KB へ引き上げた** ── 通常の増加である(誤取込ではない)。歌声と楽器を分けるニューラルの
 * 音源分離が使う ONNX Runtime の wasm(`onnxruntime-web` 1.31.1。実測 14,848,852 byte = 14500 KB)と glue(24 KB)、ワーカー本体(約 90 KB)が
 * 入る分で、実測 38246.7 KB(約 750 KB の余裕)。wasm は**押した人のワーカーが初めて取りに行く**だけで、precache には載せない
 * (`sw-source.ts` の `ORT_WASM_PRECACHE_SKIP`)。使わない人の install にも常駐メモリにも載らない。⚠ **撤廃はしない**(誤取込 1 本は今も止まる)。
 */
// 🔴 2026-11-22(実機の UI の崩れ PR B)に 39000 → 40000 KB へ引き上げた ── 通常の増加(CSS・マニュアル・お知らせ)で 3.0 KB 超えた。
//   重い dep の誤取込・生成物の取り違えではない(配る量 39003 KB。duckdb・pdf は別立てで cap の外のまま)。残量は約 997 KB(2.5%)。
// 🔴 2026-11-30(v4.3 PR-4 / #2130 データフロー図)に 40000 → 41000 KB へ引き上げた ── 通常の増加(純関数の図・CSS・お知らせ・
//   マニュアル)で 16.4 KB 超えた。重い dep の誤取込・生成物の取り違えではない(新規の依存は 0。配る量 40016.4 KB)。残量は約 984 KB(2.4%)。
const SHIPPED_CAP_KB = 41000;

/**
 * 配る量の下限。KB。⚠ **cap だけでは片側しか見ていない** ── entry chunk を
 * 0 バイトにしても「配る量が減った」だけで通っていた(レビュー 2 巡目 M-1)。
 * 取り違え・chunk 欠落は**縮む方向**にも起きる。
 * ⚠ mermaid の chunk 群(約 3.3 MB)が丸ごと消えると図が描けなくなるが、
 * **画面はソース表示に落ちるだけで壊れない**ので気づきにくい ── 床がその検出器。
 *
 * 🔴 **床は kind ごとに持つ**(P8 段㉒。実際に deploy を止めて分かった)。
 * `dev` は**いまの main を今ビルドした物**なので、現在の実測(4963.5 KB)に
 * 対する床でよい。`product` は**過去に release した成果物そのもの**を配るので、
 * 今日の dev に合わせた床を当てると、**古い release が必ず落ちる** ──
 * 実際 `v3.0.0`(1648.7 KB。この PR の前にビルドされたもの)が
 * 「下限を 1851.3 KB 下回る」で job ごと落ち、**dev の deploy まで巻き添えで
 * 止まった**(dev のビルドと検品は通っていたのに、公開の step へ到達しなかった)。
 *
 * ⚠ product 側の床は「**空 / 途中で切れた zip を弾く**」ことだけを狙う ──
 * 版が上がるたびに追随させる性質のものではない(cap と同じで、規律ではなく
 * 手違いの検出器である)。
 */
const SHIPPED_FLOOR_KB = { dev: 3500, product: 800 };

/**
 * 🔴 **「持ち歩ける 1 枚」の雛形だけの予算**(#400 段④。2026-08-29 に本番を止めて足した)。
 *
 * ⚠ これは**アプリの配る量ではない** ── 訪問者は落とさない(押したときだけ取りに行く)。
 *   だから上の cap には数えないが、**数えないことと見ないことは別**である。
 * 🔑 実測 **7051.7 KB**(2026-08-29、`VITE_PKC_KIND=product npm run build:portable`)。
 *   アプリ本体(6512.1 KB)を 1 枚へ inline するので、binary が base64 で膨らむぶん大きい。
 * ⚠ 余裕は約 1950 KB ── **誤取込 1 本(数百 KB〜MB)は止まる**。
 *   下限は「空 / 途中で切れた雛形」だけを狙う(実測の半分以下)。
 * 🔑 2026-09-04(#648 段③)にマニュアルの page を 1 枚の中へ焼き込んだ ── 実測 **7613.5 KB**
 *   (dev の kind で `npm run build:portable`。+562 KB = page 391 KB を JSON で逃がした分)。
 *   cap 9000 KB の内に収まったので動かしていない(余裕は約 1390 KB ── 誤取込 1 本は今も止まる)。
 * 🔑 **2026-09-06(#707)に 9000 → 9800 KB へ引き上げた**。数式の書体を **data: URL で
 *   焼き込んだ**ため ── 実測 **8556.2 KB**(dev。+942.7 KB。woff2 250.2 KB が
 *   base64 で 4/3 倍になる)。
 *   🔴 **焼き込みは値切れない** ── 1 枚には隣の `assets/` が無いので、`url(./…woff2)` は
 *   どこも指さない。⚠ しかも**それを止める計器が無かった**(`externalRefs` は HTML 属性しか
 *   見ておらず、inline した `<style>` の中の `url(...)` を 1 件も拾わない)── 配ると
 *   **数式だけ代替書体で出る**のに誰の計器も鳴らない、という形だった。
 *   いまは `cssUrlRefs`(`build/portable/shell-scan.mjs`)が畳んだ CSS も見る。
 *   ⚠ 余裕は約 1240 KB ── **誤取込 1 本は今も止まる**。
 * 🔑 **2026-09-29(v3.3.0 の本番配布)に 9800 → 11200 KB へ引き上げた**。実測 **9900.7 KB**
 *   (product。release run 36518880340 の zip と手元の再現が同じ値)── cap を 100.7 KB 超え、
 *   `pages.yml` の product 検品で **本番配布が止まった**(run 36519233180)。
 *   ⚠ 取り違えではない:同じ run の dev 側の雛形も 9.67 MB(= 9900 KB)で一致し、
 *   アプリ本体 8994.1 KB を 1 枚へ inline した大きさとして釣り合う。
 *   9/06 からの +1344 KB は図案の書体(21 本)・DuckDB の配線・数式などの通常増加。
 *   ⚠ **この cap は release の zip でしか鳴らない**(dev / nightly は雛形を検品しない)ので、
 *   触れたことに気づくのが配る日になる ── 夜に見る門は別 issue で追う。
 *   ⚠ 余裕は約 1300 KB ── **誤取込 1 本は今も止まる**。
 * 🔑 **2026-10-02(#1157)に 11200 → 12500 KB へ引き上げた**。夜に雛形を焼いて検品する
 *   step を足し、**足したその場で鳴った** ── 実測 **11924.6 KB**(product。cap を 724.6 KB 超過)。
 *   ⚠ 取り違えではない:同じ日に mermaid 11 → 12 でアプリ本体の cap が 9300 → 11500 へ
 *   上がっており(#1263)、本体 11006.2 KB を 1 枚へ inline した大きさとして釣り合う
 *   (9/29 は本体 +906 KB、今日は +918 KB ── 差は同じ)。
 *   🔴 つまり **次の release は確実に止まっていた**(#1157 が追っていた形そのもの)。
 *   ⚠ 余裕は約 575 KB ── 本体の cap の余裕(493.8 KB)と同じ桁で、**誤取込 1 本は今も止まる**。
 * 🔑 **2026-10-13(#1605)に 12500 → 13500 KB へ引き上げた**。10-12 の夜に実測 **12646.4 KB**
 *   (cap を 146.4 KB 超過)で鳴った。本体が 11938.1 KB に増えた分を 1 枚へ inline した大きさとして
 *   釣り合う(10-02 は本体 11006.2 KB → 雛形 11924.6 KB、差 +918 KB / 今回は差 +708 KB)。取り違えではない。
 *   ⚠ **この cap は release の zip でも鳴る** ── 放っておくと次の本番配布が止まっていた。
 * 🔑 **2026-10-25(#1882)に 13500 → 14500 KB へ引き上げた**。v3.4.0 の zip の雛形が cap を 35.5 KB 超え
 *   (実測 約 13535 KB)、`pages.yml` の Deploy product が 10-19 12:25 から落ち続け、**本番 `/` に v3.4.0 が
 *   届かず、`/dev/` も 10-19 の #1892 から配られていなかった**。本体の通常増加(10-13 → 10-19 の機能追加)の分で、
 *   取り違えではない。⚠ 余裕は約 965 KB ── **誤取込 1 本は今も止まる**。
 * 🔑 **2026-10-25(#528)に 14500 → 20000 KB へ引き上げた**。plotly(4.8 MB)と React のランタイム・Tailwind(合計約 5.5 MB)を
 *   1 枚へ inline した分で、実測 18.57 MB(= 約 19015 KB)。本体の cap(13000 → 19000)と同じ理由で、取り違えではない。
 *   ⚠ 余裕は約 1000 KB ── **誤取込 1 本は今も止まる**。
 * 🔑 **2026-10-25(#952 B1・#674)に 20000 → 27000 KB へ引き上げた**。声の仕上げのワーカー(RNNoise の wasm 入り、約 4.8 MB)を
 *   1 枚へ inline した分で、実測 24.86 MB(= 約 25457 KB)。本体の cap(19000 → 24000)と同じ理由。取り違えではない。⚠ **誤取込 1 本は今も止まる**。
 */
const PORTABLE_CAP_KB = 27000;
const PORTABLE_FLOOR_KB = 3000;

/**
 * 🔴 **DuckDB の一式だけの予算**(#682。裁定 2026-09-15 = PKC3 自身が配る)。
 *
 * ⚠ これも**アプリの配る量ではない** ── 訪問者は落とさない(DuckDB を選んで
 *   押したときだけ取りに行き、IDB へ置く)。だから上の cap には数えない。
 * 🔴 だが**数えないことと見ないことは別**である ── 外した瞬間、この中身は
 *   0 バイトでも 100 MB でも通るようになるので、ここで別に見る。
 * 🔑 実測 **41375.4 KB**(器は 2026-09-15 / 拡張は 2026-09-16):
 *   `duckdb-eh.wasm` **35072.0 KB** + `duckdb-browser-eh.worker.js` **755.1 KB**
 *   + 拡張 3 つ **5548.3 KB**(parquet 3142.9 / sqlite_scanner 1603.2 / json 802.2)。
 *   ⚠ 素の版(`eh`)だけ ── スレッド版(`coi`)は実測で遅く・重く・壊れやすかった
 *   (設計 doc §5)ので配らない。
 * ⚠ 余裕は約 4620 KB ── 上流の版上げと拡張の育ちは吸うが、**もう 1 つの版を
 *   誤って取り込む**(`mvp` 39.4 MiB / `coi` 34.0 MiB のどちらか)は止まる。
 * ⚠ **配る量は判断理由にしない**(不可侵指示 2026-08-03)── ここは手違いの検出である。
 * ⚠ 下限は「空 / 途中で切れた一式」だけを狙う(実測の半分弱)。
 *   🔴 **拡張が 1 つ落ちる**のは量では止まらない(総量の 2%)ので、
 *   そちらは `dist-inspect.mjs` の `DUCKDB_REQUIRED` が**集合で**見る。
 */
const DUCKDB_CAP_KB = 46000;
const DUCKDB_FLOOR_KB = 20000;

/**
 * 🔴 **PDF を PKC の画面で読む窓の一式だけの予算**(#275 段①。裁定: 設定で選んだ人だけ)。
 *
 * ⚠ これも**アプリの配る量ではない** ── 訪問者は落とさない(設定を入にして PDF の別窓を押したときだけ
 *   取りに行く)。だから上の cap には数えず、precache にも載せない。
 * 🔴 だが**数えないことと見ないことは別**である ── 外した瞬間、この中身は 0 バイトでも 100 MB でも
 *   通るようになるので、ここで別に見る。
 * 🔑 実測 **4183.6 KB**(2026-10-02、dev の build。`pdf/lib/` だけ):pdf.js 本体(legacy 版)+ 解析 worker +
 *   日本語を含む cmap(168 本)+ 標準書体 + 画像の復号 wasm 3 つ。窓の小さな HTML / JS(約 28 KB)は
 *   precache に載る**ふつうの配る物**で、上の cap の内で数える。
 *   ⚠ 余裕は約 3800 KB ── pdf.js の版上げ(+数百 KB)は吸うが、**別の一式(`legacy/` の 16 MB や
 *   `*.map` の 10 MB)を誤って取り込む**のは止まる。
 * ⚠ **配る量は判断理由にしない**(不可侵指示 2026-08-03)── ここは手違いの検出である。
 * ⚠ 下限は「空 / 途中で切れた一式」だけを狙う(実測の半分弱)。🔴 **日本語の cmap が 1 つ落ちる**のは
 *   量では止まらない ── そちらは `dist-inspect.mjs` の `PDF_REQUIRED` が**集合で**見る。
 */
const PDF_CAP_KB = 8000;
const PDF_FLOOR_KB = 2000;

/**
 * 🔴 **焼いたマニュアル(`manual.html`)の下限**(#645 段②)。
 * ⚠ 上限は要らない(アプリの cap の内で数える)。下限だけ ── 描画が空振りして
 *   見出し 0 本の page を配ろうとしたとき、plugin の門(見出しの本数)が**外された日**にも
 *   ここが鳴る(入力の門と出力の門は別物 ── CLAUDE.md §8)。
 * 🔑 実測 **334.9 KB**(2026-09-02)。下限はその 1/3 弱 ── 事故の桁だけを止める。
 */
const MANUAL_FLOOR_KB = 100;

/** 中身を読む対象(テキストの生成物だけ。wasm は読まない)。 */
const TEXTUAL = /\.(?:js|mjs|cjs|css|html|webmanifest|json)$/;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full));
    // path 区切りは常に `/`(規則側は `/` 区切り前提で basename を取る)
    else out.push({ path: relative(DIST, full).split(sep).join('/'), bytes: st.size });
  }
  return out;
}

const kind = positional[0];
if ((kind !== 'product' && kind !== 'dev') || unknownFlags.length > 0) {
  if (unknownFlags.length > 0) console.error(`知らない旗: ${unknownFlags.join(' ')}`);
  console.error(
    'usage: node scripts/check-dist.mjs <product|dev> [dir] ' +
      '[--require-manual] [--require-precache-list] [--require-duckdb] [--require-pdf]',
  );
  process.exit(2);
}

let files;
try {
  files = walk(DIST);
} catch (e) {
  // ⚠ 原因を握り潰さない。壊れた symlink 1 本でも `statSync` は throw するので、
  // 一律「dist が無い」と言うと CI ログを読む人を確実に迷わせる
  if (e?.code === 'ENOENT' && e.path === DIST) {
    console.error(`✗ 検品対象が無い(先に build する): ${DIST}`);
  } else {
    console.error(`✗ 検品対象を走査できない: ${e?.message ?? e}`);
  }
  process.exit(1);
}

const text = new Map();
for (const f of files) {
  // ⚠ **雛形は読まない**(7 MB の 1 枚)── 規則はこの file の中身を 1 つも見ないので、
  //    読むのは丸ごと無駄である(そして inline map の走査が誤検知しうる)
  if (f.path === PORTABLE_TEMPLATE || f.path === MANUAL_PAGE) continue; // 規則は中身を 1 つも見ない
  // ⚠ pdf.js の実体(`pdf/lib/`)は読まない ── 規則は中身を 1 つも見ない(別立ての予算と集合だけ)。
  //    読むと pdf.js の minified に在る `import(…)` の組み立てを「参照」と誤読して落ちる。
  //    🔑 窓の小さな JS(`pdf/reader.js` など)は読む ── 参照の突合に載る(`dist-inspect.mjs` の `pdfPaths`)
  if (f.path.startsWith(PDF_DIR)) continue;
  if (!f.path.endsWith('.map') && TEXTUAL.test(f.path)) {
    text.set(f.path, readFileSync(join(DIST, f.path), 'utf-8'));
  }
}

const { lines, errors } = inspectDist({
  kind,
  capKb: SHIPPED_CAP_KB,
  floorKb: SHIPPED_FLOOR_KB[kind],
  sidecarCapKb: PORTABLE_CAP_KB,
  sidecarFloorKb: PORTABLE_FLOOR_KB,
  manualFloorKb: MANUAL_FLOOR_KB,
  // 🔴 焼きたての product だけ manual.html の実在を要求する(release.yml / nightly.yml が渡す)
  requireManual: flags.includes('--require-manual'),
  /**
   * 🔴 **焼きたての一式だけ `precache.json` の実在を要求する**(2026-09-09)。
   * ⚠ `pages.yml` の product の検品は**過去の zip**なので付けない ── 付けると
   *   #532 段 B より前に切った release(v3.2.0)が落ちて `/dev/` が止まる。
   */
  requirePrecacheList: flags.includes('--require-precache-list'),
  duckdbCapKb: DUCKDB_CAP_KB,
  duckdbFloorKb: DUCKDB_FLOOR_KB,
  /**
   * 🔴 **焼きたての一式だけ DuckDB の実在を要求する**(#682)。
   * ⚠ `pages.yml` の product の検品は**過去の zip** なので付けない ── 付けると
   *   DuckDB より前に切った release(v3.2.0 / v3.3.0)が落ちて `/dev/` が止まる
   *   (2026-09-09 に `precache.json` で**実際に 2 回止めた**形である)。
   */
  requireDuckdb: flags.includes('--require-duckdb'),
  pdfCapKb: PDF_CAP_KB,
  pdfFloorKb: PDF_FLOOR_KB,
  /**
   * 🔴 **焼きたての一式だけ PDF の窓の実在を要求する**(#275 段①)。
   * ⚠ `pages.yml` の product の検品は**過去の zip** なので付けない ── 付けると PDF の窓より前に切った
   *   release(v3.3.0)が落ちて `/dev/` が止まる(DuckDB で**実際に止めた**形である)。
   */
  requirePdf: flags.includes('--require-pdf'),
  files,
  text,
});
for (const l of lines) console.log(l);
if (errors.length > 0) {
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}
console.log('  ✓ ok');
