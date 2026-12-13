/** @vitest-environment node */
/**
 * workflow の **step の重複**を止める(2026-08-09)。
 *
 * 🔴 実際に踏んだ事故: `office-wasm-build.yml` に同じ step が **3 組**貼り付いており
 * (`id: c_tar` が 3 回)、GitHub が workflow を**解析できなくなった** ──
 * `event: push` で **job 0 件のまま即 failure**、run の名前が workflow 名ではなく
 * **ファイルパス**になる。同一 job 内の step id は一意でなければならない。
 *
 * ⚠ **手元の検査は全部通っていた**。`yaml.safe_load` ✓ / タブ無し ✓ / 制御文字無し ✓ /
 * 「重複キー無し」✓ ── 最後のが効かなかったのは、step が **mapping ではなく
 * sequence の要素**だからである。**同じ要素が 2 つ在る sequence は完全に正しい YAML**。
 * つまり「重複キー」を見る検査は、この形の重複を**構造上 1 件も検出できない**。
 * 原因を heredoc だと**推測して 1 往復無駄にした**ので、機械で止める。
 *
 * ⚠ 空振り防止は「id が 1 件でもある」では足りない(走査が 1 job しか見られなく
 * なっても満たされる)。**素の grep 件数と突き合わせる** ── job の切り出しが壊れて
 * step を取りこぼしたら、その瞬間に数が合わなくなる。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const DIR = '.github/workflows';

const FILES = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f));

interface Step {
  file: string;
  job: string;
  line: number;
  id: string;
}

/**
 * `jobs:` 配下の各 job を切り出し、その中の `id:` を集める。
 * ⚠ `with:` の中にも `id` という入力名がありうるので、**step の直下**
 * (`- name:` / `- uses:` / `- run:` と同じ深さ)だけを拾う。
 */
function collect(): Step[] {
  const out: Step[] = [];
  for (const file of FILES) {
    const lines = readFileSync(join(DIR, file), 'utf-8').split('\n');
    let inJobs = false;
    let job = '';
    let stepIndent = -1;
    for (const [n, line] of lines.entries()) {
      if (/^jobs:\s*$/.test(line)) {
        inJobs = true;
        continue;
      }
      if (!inJobs) continue;
      if (/^\S/.test(line)) {
        inJobs = false; // jobs: と同じ深さの別キーへ抜けた
        continue;
      }
      const j = /^ {2}([A-Za-z_][\w-]*):\s*$/.exec(line);
      if (j) {
        job = j[1]!;
        stepIndent = -1;
        continue;
      }
      const s = /^(\s*)- (?:name|uses|run|id):/.exec(line);
      if (s) stepIndent = s[1]!.length;
      if (stepIndent < 0) continue;
      // ⚠ `id:` は **2 つの書き方**で現れる ── `- id: x`(要素の 1 行目)と
      // `  id: x`(2 行目以降)。前者を落としていて空振り防止に叱られた。
      // 揃うのは字下げではなく**キーの開始列**なので、そちらで判定する
      const m = /^(\s*)(- )?id: (\S+)\s*$/.exec(line);
      if (!m) continue;
      const column = m[1]!.length + (m[2] ? 2 : 0);
      if (column === stepIndent + 2) out.push({ file, job, line: n + 1, id: m[3]! });
    }
  }
  return out;
}

describe('workflow の step', () => {
  const steps = collect();

  it('🔴 走査が step を取りこぼしていない(素の grep と件数が一致する)', () => {
    // ⚠ これが空振り防止の本体。「1 件でもある」では、job の切り出しが壊れて
    // 1 job しか見えなくなっても満たされてしまう
    let raw = 0;
    for (const file of FILES) {
      for (const line of readFileSync(join(DIR, file), 'utf-8').split('\n')) {
        if (/^\s+(?:- )?id: \S+\s*$/.test(line)) raw += 1;
      }
    }
    expect(raw).toBeGreaterThan(0);
    expect(steps.length).toBe(raw);
  });

  it('🔴 同一 job 内の step id が一意(重複すると GitHub が workflow ごと読めなくなる)', () => {
    const seen = new Map<string, Step>();
    const dupes: string[] = [];
    for (const s of steps) {
      const key = `${s.file}::${s.job}::${s.id}`;
      const first = seen.get(key);
      if (first) dupes.push(`${s.file}:${s.line} id:${s.id}(${s.job}) ── ${first.line} 行目と重複`);
      else seen.set(key, s);
    }
    expect(dupes).toEqual([]);
  });

  it('🔴 ccache の鍵は Qt の同一性を含む(同じパスで中身が変わる罠)', () => {
    // 🔴 2026-08-10 に実測で踏んだ。Qt を 6.11 → 6.9 に替えたのに、`make` が
    // `undefined symbol: QObject::doSetProperty(char const*, QVariant const&, QVariant*)`
    // で落ちた。**この参照版のシグネチャは 6.11 にしか無い**(6.9 はポインタ版のみ)──
    // つまり **6.11 のヘッダでコンパイルされた古い object が ccache から出ていた**。
    //
    // 原因: LibreOffice は **depend mode の ccache** を使い、`$QT6DIR` は版が変わっても
    // **パスが同じ**なので、中身だけ変わったヘッダを取りこぼす。
    //
    // ⚠ **Qt キャッシュの鍵は直したのに、ccache の鍵を直していなかった**
    // (「1 巡目の修正は 2 巡目の対象である」を自分で踏んだ)。注意書きでは 2 度目を
    // 止められないので、機械で止める。
    const keys: { file: string; line: number; key: string }[] = [];
    for (const file of FILES) {
      const lines = readFileSync(join(DIR, file), 'utf-8').split('\n');
      for (const [n, line] of lines.entries()) {
        const m = /^\s*(?:key|restore-keys):\s*(\S.*)$/.exec(line);
        if (m) keys.push({ file, line: n + 1, key: m[1]! });
        // `restore-keys: |` のブロック本体も拾う
        if (/^\s*restore-keys:\s*\|\s*$/.test(line)) {
          for (let i = n + 1; i < lines.length; i += 1) {
            const body = lines[i]!;
            if (body.trim() === '' || !/^\s{10,}\S/.test(body)) break;
            keys.push({ file, line: i + 1, key: body.trim() });
          }
        }
      }
    }
    // 空振り防止 ── ccache の鍵が実際に在ること
    const ccacheKeys = keys.filter((k) => /ccache/.test(k.key));
    expect(ccacheKeys.length).toBeGreaterThan(0);

    const offenders = ccacheKeys
      .filter((k) => !/inputs\.qt_ref/.test(k.key))
      .map((k) => `${k.file}:${k.line}: ${k.key}`);
    expect(offenders).toEqual([]);
  });

  it('🔴 同一 job 内に同じ step 名が 2 つ無い(貼り付けの取り違えを見つける)', () => {
    // id 重複だけを見ると、**id を持たない step の複製**が素通りする
    // (実際の事故では `- name: 上流 Qt6 経路の取りこぼしを当てる` も 3 つあった)。
    // ⚠ GitHub は名前の重複を拒まないので、これは構文ではなく**取り違えの検出**である
    const seen = new Map<string, number>();
    const dupes: string[] = [];
    for (const file of FILES) {
      const lines = readFileSync(join(DIR, file), 'utf-8').split('\n');
      let job = '';
      let inJobs = false;
      for (const [n, line] of lines.entries()) {
        if (/^jobs:\s*$/.test(line)) inJobs = true;
        else if (/^\S/.test(line)) inJobs = false;
        if (!inJobs) continue;
        const j = /^ {2}([A-Za-z_][\w-]*):\s*$/.exec(line);
        if (j) {
          job = j[1]!;
          continue;
        }
        const m = /^\s*- name: (.+?)\s*$/.exec(line);
        if (!m) continue;
        const key = `${file}::${job}::${m[1]!}`;
        const first = seen.get(key);
        if (first) dupes.push(`${file}:${n + 1} "${m[1]!}" ── ${first} 行目と重複`);
        else seen.set(key, n + 1);
      }
    }
    expect(dupes).toEqual([]);
  });
});

/**
 * 夜の検査は **1 つ落ちても後ろを止めない**(#221、2026-08-17)。
 *
 * 🔴 実際に踏んだ事故: `Probe — sidebar` が落ちた **13 晩**、その後ろの
 * `Probe — editor` / `Probe — kanban` は step の既定(前が落ちたら skip)で
 * **1 度も走っていなかった**。⚠ 症状は「赤が 1 つ」に見えるので、
 * **走っていない検査が 2 つある**ことは run を開いても分からない
 * (`editor` は同じ空振り検定を持っており、走っていれば同じ日に露見していた)。
 * 🔑 CLAUDE.md「回すものの粒度: **1 job = 1 主張**。落ちたとき何が壊れたか、
 * 名前で言える形にする」。文言では 2 度目を止められないので機械で止める。
 *
 * 🔴 **2026-09-05(#695)、その「1 主張」を job の粒度でやり直した。**
 * `heavy` 1 本が 30 分の門に当たって **cancelled** になると、末尾に置いていた
 * 台帳 step の `if: !cancelled()` が偽 = **skip** ── つまり **赤い晩ほど台帳に
 * 出ない**。#221 で直したはずの「赤いまま放置される導線」が、timeout の形で
 * 戻っていた(run #38 / #40 で実測)。だから台帳は**別 job**(`needs` +
 * `if: always()`)にし、ここの pin も **job の形**で書き直す。
 */
describe('nightly の job と step', () => {
  const YML = join(DIR, 'nightly.yml');
  /** 前が落ちても走る印。 */
  const GUARD = '!cancelled()';
  /** 仕込みが揃った晩だけ走る印。 */
  const SETUP_GATE = "steps.setup_ok.outputs.ok == '1'";

  interface NightlyStep {
    line: number;
    name: string;
    id: string | null;
    ifExpr: string;
    run: string;
    /**
     * 🔴 **step の `env:`**(#713、2026-09-05)。
     *
     * ⚠ 直す前は**採っていなかった**うえに、`env:` の中身(10 字下げ)が
     *   `run: |` の本体と同じ規則で `run` へ流れ込んでいた ── そして直後の
     *   `run:` 行が `cur.run` を**上書き**するので、結局どこにも残らなかった。
     * 🔑 帰結:**step の `env` を消しても、落ちる検査が 1 つも無い**状態だった。
     * ⚠ 2026-09-05 に図の全数は PR gate へ移したので `PKC3_HEAVY` 自体が消えたが、
     *   **`env` を採る作りは残す** ── 次に「環境変数でしか走らない step」を足した日、
     *   採れていなければ同じ穴がそのまま再現する。
     */
    env: string[];
  }
  interface NightlyJob {
    line: number;
    name: string;
    ifExpr: string;
    timeout: string | null;
    needs: string[];
    steps: NightlyStep[];
  }

  /**
   * `jobs:` 配下を job ごとに切り出す(この repo に YAML parser は入っていない)。
   *
   * 🔴 初稿(job が 1 本だった頃)は head を `- (name|uses):` で採っていたので、
   * **`- run:` 始まりの step を 1 つも見ていなかった**。しかも空振り防止の側が
   * **同じ正規表現**だったので必ず一致し、**見えていないことを検出できなかった**
   * ── 下の空振り防止は**わざと緩い規則**で数える(CLAUDE.md §1)。
   *
   * ⚠ **コメント行と空行は読まない** ── 「実行する行だけを見る」(CLAUDE.md §1
   *   の 5 度目)。job の間に置いた列 0 のコメントを本文と数えると、そこで
   *   `jobs:` を抜けたと誤読して**以降の job が丸ごと見えなくなる**。
   * ⚠ `needs:` は **inline 形**(`[a, b]`)だけを読む ── block 形へ書き換えると
   *   ここが空になるが、下の「ledger の needs に全 job が在る」が落ちて気づく。
   */
  function nightlyJobs(): NightlyJob[] {
    const lines = readFileSync(YML, 'utf-8').split('\n');
    const jobs: NightlyJob[] = [];
    let job: NightlyJob | null = null;
    let cur: NightlyStep | null = null;
    let inJobs = false;
    const closeStep = (): void => {
      if (job && cur) job.steps.push(cur);
      cur = null;
    };
    /** いま 10 字下げの続きが何のものか(`env:` / `run: |` / どちらでもない)。 */
    let block: 'env' | 'run' | null = null;
    for (const [n, line] of lines.entries()) {
      if (/^\s*(#|$)/.test(line)) continue; // コメント・空行
      if (/^jobs:\s*$/.test(line)) {
        inJobs = true;
        continue;
      }
      if (!inJobs) continue;
      if (/^\S/.test(line)) {
        closeStep();
        inJobs = false; // jobs: と同じ深さの別キーへ抜けた
        continue;
      }
      const head = /^ {2}([A-Za-z_][\w-]*):\s*$/.exec(line);
      if (head) {
        closeStep();
        job = { line: n + 1, name: head[1]!, ifExpr: '', timeout: null, needs: [], steps: [] };
        jobs.push(job);
        continue;
      }
      if (!job) continue;
      const jobKey = /^ {4}([\w-]+):(?: (.+?))?\s*$/.exec(line);
      if (jobKey) {
        const v = jobKey[2] ?? '';
        if (jobKey[1] === 'timeout-minutes') job.timeout = v;
        if (jobKey[1] === 'if') job.ifExpr = v;
        if (jobKey[1] === 'needs')
          job.needs = v
            .replace(/[[\]]/g, '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        continue;
      }
      const stepHead = /^ {6}- ([\w-]+): (.+?)\s*$/.exec(line);
      if (stepHead) {
        closeStep();
        cur = { line: n + 1, name: '', id: null, ifExpr: '', run: '', env: [] };
        block = null;
        if (stepHead[1] === 'name') cur.name = stepHead[2]!;
        if (stepHead[1] === 'id') cur.id = stepHead[2]!;
        if (stepHead[1] === 'run') {
          cur.run = stepHead[2]!;
          block = 'run';
        }
        continue;
      }
      if (!cur) continue;
      /**
       * ⚠ **8 字下げの key が来たら、続きの持ち主を切り替える**(#713)。
       *   これが無いと `env:` の中身が `run: |` の本体として読まれ、
       *   直後の `run:` 行に**上書きされて消える**。
       */
      const key = /^ {8}([\w-]+):(.*)$/.exec(line);
      if (key) block = key[1] === 'env' ? 'env' : key[1] === 'run' ? 'run' : null;
      const name = /^ {8}name: (.+?)\s*$/.exec(line);
      if (name) cur.name = name[1]!;
      const id = /^ {8}id: (\S+)\s*$/.exec(line);
      if (id) cur.id = id[1]!;
      const ifExpr = /^ {8}if: (.+?)\s*$/.exec(line);
      if (ifExpr) cur.ifExpr = ifExpr[1]!;
      const run = /^ {8}run: (.+?)\s*$/.exec(line);
      if (run) cur.run = run[1]!;
      if (/^ {10}\S/.test(line) && block === 'env') cur.env.push(line.trim());
      else if (/^ {10}\S/.test(line) && block === 'run') cur.run += `\n${line.trim()}`;
    }
    closeStep();
    return jobs;
  }

  const jobs = nightlyJobs();
  const allSteps = jobs.flatMap((j) => j.steps.map((s) => ({ ...s, job: j.name })));
  const ledger = jobs.find((j) =>
    j.steps.some((s) => s.run.includes('scripts/nightly-red.mjs')),
  );

  it('🔴 切り出しが job を取りこぼしていない(素の grep と件数が一致する)', () => {
    // ⚠ 空振り防止は**別の(緩い)規則**で数える ── 切り出しと同じ regex で数えると
    //    「見えていない job」がある状態でも必ず一致してしまう
    const lines = readFileSync(YML, 'utf-8').split('\n');
    const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
    expect(start, '`jobs:` が無い').toBeGreaterThan(-1);
    const raw = lines
      .slice(start + 1)
      .filter((l) => /^ {2}\S+:\s*$/.test(l) && !/^\s*#/.test(l)).length;
    // ⚠ **床は 3**(2026-09-11 に 5 から下げた)── 全量 smoke の 2 job を
    //    `smoke.yml`(押したときだけ)へ引っ越したためである。
    //    🔑 床を下げるのは、「取りこぼしを検出できない」側へ倒れるので、
    //    減らすときは**理由を 1 行書く**(書けないなら、それは事故である)。
    expect(raw, 'job を 1 つも見つけられていない').toBeGreaterThanOrEqual(3);
    expect(jobs.length).toBe(raw);
  });

  it('🔴 切り出しが step を取りこぼしていない(素の grep と件数が一致する)', () => {
    const raw = readFileSync(YML, 'utf-8')
      .split('\n')
      .filter((l) => /^ {6}- \S/.test(l)).length;
    expect(raw).toBeGreaterThan(15);
    expect(allSteps.length).toBe(raw);
  });

  it('🔴 全 step が id を持つ', () => {
    // ⚠ 台帳が読むのは **job の結果**になった(#695)が、id はまだ 2 つの役に立つ:
    //    ① `setup_ok` の gate は `steps` context を読むので、id が無いと成立しない
    //    ② run を開いた人が step を名前で指せる
    const offenders = allSteps
      .filter((s) => !s.id)
      .map((s) => `${YML}:${s.line} ${s.job} / ${s.name || s.run}`);
    expect(offenders).toEqual([]);
  });

  it('🔴 各 job に timeout-minutes が在り、15 分を超えない', () => {
    // 🚫 **上げて誤魔化さない**(user 指示 2026-07-30「CI を長くしない」)──
    //    #695 の直しは「30 分の門を上げる」ではなく「並べて 15 分に収める」である。
    //    ⚠ 門を伸ばすと tripwire が鈍り、次に本当に遅くなった晩に鳴らない。
    const missing = jobs.filter((j) => !j.timeout).map((j) => `${YML}:${j.line} ${j.name}`);
    expect(missing, 'timeout-minutes を持たない job が在る').toEqual([]);
    const tooLong = jobs
      .filter((j) => Number(j.timeout) > 15)
      .map((j) => `${YML}:${j.line} ${j.name} = ${j.timeout}`);
    expect(tooLong, 'timeout を伸ばして誤魔化している').toEqual([]);
  });

  it('🔴 probe の step は全部「前が落ちても走る」(13 晩 skip された形を止める)', () => {
    const probes = allSteps.filter((s) => s.name.startsWith('Probe —'));
    // 空振り防止 ── probe を 1 つも見つけられていないなら検査になっていない
    expect(probes.length, 'probe の step を見つけられていない').toBeGreaterThanOrEqual(5);
    const offenders = probes
      .filter((s) => !s.ifExpr.includes(GUARD))
      .map((s) => `${YML}:${s.line} ${s.name}`);
    expect(offenders).toEqual([]);
  });

  /**
   * 🔴 **図案の符号位置を、上流と夜だけ突き合わせる step が在る**(#849、2026-09-13)。
   *
   * ⚠ いままでは焼くとき(`npm run icons:font`)にしか検めておらず、上流が符号位置を
   * 動かしても焼き直すまで気づけなかった。⚠ **見るのは実行する行**(`run:` の中身)
   * ── コメントに「回している」と書くだけでは、この検査は満たせない(CLAUDE.md §1
   * 「範囲が広すぎて無関係な散文に満たされる」の 5 度目・10 度目と同型)。
   */
  it('🔴 図案の符号位置を、上流と夜だけ突き合わせる step が在る(#849)', () => {
    const checks = allSteps.filter((s) => s.id === 'icon_codepoints_check');
    // 空振り防止 ── 見つからないなら検査になっていない
    expect(checks.length, 'icon_codepoints_check の step が見つからない').toBe(1);
    const step = checks[0]!;
    // 🔴 見るのは `run:` の中身であって、`name:` や周りのコメントではない
    expect(step.run, '焼く物(icons:font)ではなく検める物(--check)を回していない').toContain(
      'build-icon-font.mjs --check',
    );
    expect(step.ifExpr, '前が落ちると走らない(#221 の教訓)').toContain(GUARD);
    // 🔴 「上流を取得できなかった」(exit 2)を、赤(exit 1)と混ぜていない ──
    //    CLAUDE.md §4「対照群が届かない回は『判定不能』と書く。結果を読まない」
    expect(step.run, '「測れなかった」(exit 2)を仕分けていない').toContain('-eq 2');
    expect(step.run, '測れなかった回を warning に落としていない(赤のまま)').toContain(
      '::warning::',
    );
    expect(step.run, '測れなかった回でも exit 0 にしていない(赤のまま)').toContain('exit 0');
  });

  /**
   * 🔴 **その仕分けが、本当に走るのかを見る**(2026-09-13、#849)。
   *
   * ⚠ すぐ上の検査は**字面を pin しているだけ**なので、**1 度も到達しない仕分け**でも
   * 緑になる(CLAUDE.md §2「経路が一度も通っていない」)。実際 1 稿目は
   * `node … --check; code=$?` と書いてあり、GitHub Actions の既定の shell が
   * **`bash -e`** なので、**`node` が 0 以外で終わった瞬間に打ち切られて
   * `code=$?` へ 1 度も来ない** ── つまり「exit 2 は warning」は死んだ枝で、
   * **上流を取りに行けなかった晩が赤になる**。字面の検査はどちらでも緑だった。
   *
   * 🔑 だから**本物の道具で 1 回やってみる**(CLAUDE.md「門が掛かっていることの
   * 確認」)── `run:` の中身を `bash -e` で実際に走らせ、`node` を差し替えて
   * **3 通りの終わり方**を見る。⚠ 3 通り揃えるのが肝で、`0` だけ見ると
   * 「何をしても 0 で終わる」実装と区別が付かない。
   */
  it('🔴 その run を bash -e で実際に走らせると、0 / 1 / 2 が仕分けられる(#849)', () => {
    const step = allSteps.find((s) => s.id === 'icon_codepoints_check');
    expect(step, 'step が見つからない(空振り)').toBeDefined();
    const dir = mkdtempSync(join(tmpdir(), 'pkc3-nightly-'));
    // 🔑 `node` を差し替える ── 実物を呼ぶと網へ出てしまうので、終わり方だけ真似る
    writeFileSync(join(dir, 'node'), '#!/bin/sh\nexit "$PKC3_FAKE_EXIT"\n', { mode: 0o755 });
    // ⚠ 抜き出した `run` の 1 行目は YAML の塊の印(`|`)である ── そのまま
    //   走らせると `|` だけの行が構文エラーになり、**どの入力でも同じ終わり方**に
    //   なってしまう(= 3 通りを見ているつもりで 1 通りも見ていない)。
    const script = step!.run.replace(/^\|-?\n/, '');
    expect(script, '塊の印が落ちていない(空振り)').not.toMatch(/^\|/);
    writeFileSync(join(dir, 'step.sh'), script);
    const run = (fake: string): { status: number | null; out: string } => {
      const r = spawnSync('bash', ['-e', join(dir, 'step.sh')], {
        env: { ...process.env, PATH: `${dir}:${process.env['PATH'] ?? ''}`, PKC3_FAKE_EXIT: fake },
        encoding: 'utf-8',
        // ⚠ 子の出力を画面へ漏らさない(`tests/repo-hygiene.test.ts` の門)──
        //   ここでは中身(`::warning::`)を読むので `pipe` で受ける
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { status: r.status, out: `${r.stdout}${r.stderr}` };
    };
    expect(run('0').status, '一致した晩なのに赤くなる').toBe(0);
    expect(run('1').status, '🔴 食い違った晩が赤にならない(気づけない)').toBe(1);
    const unknown = run('2');
    expect(unknown.status, '🔴 上流を取れなかった晩が赤になる(判定不能と赤を混ぜている)').toBe(
      0,
    );
    expect(unknown.out, '測れなかったことを何も言っていない').toContain('::warning::');
    rmSync(dir, { recursive: true, force: true });
  });

  it('🔴 仕込みの gate を持つ job では、後ろの step が全部 guard を持つ', () => {
    // 🔑 検証 step が 2 本以上ある job は、1 本落ちても残りを走らせる(#221)。
    //    ⚠ ただし**仕込みが落ちた晩は走らせない** ── 走らせても「確かめていない」を
    //    「落ちた」と読ませるだけで、本当の原因(npm ci)が名前で出なくなる。
    const gated = jobs.filter((j) => j.steps.some((s) => s.id === 'setup_ok'));
    expect(gated.length, '仕込みの gate を持つ job が 1 つも無い').toBeGreaterThanOrEqual(1);
    for (const j of gated) {
      const at = j.steps.findIndex((s) => s.id === 'setup_ok');
      const after = j.steps.slice(at + 1);
      expect(after.length, `${j.name}: gate の後ろに step が無い`).toBeGreaterThan(0);
      const noGuard = after
        .filter((s) => !s.ifExpr.includes(GUARD))
        .map((s) => `${YML}:${s.line} ${j.name} / ${s.name}`);
      expect(noGuard, 'guard を持たない step が gate の後ろに在る').toEqual([]);
      const noSetupGate = after
        .filter((s) => !s.ifExpr.includes(SETUP_GATE))
        .map((s) => `${YML}:${s.line} ${j.name} / ${s.name}`);
      expect(noSetupGate, '仕込みが落ちても走ってしまう検証 step が在る').toEqual([]);
    }
  });

  it('🔴 台帳の job は、検証 job を 1 つ残らず needs に持つ', () => {
    expect(ledger, '夜の結果を台帳へ出す job が無い').toBeDefined();
    const others = jobs
      .filter((j) => j.name !== ledger!.name)
      .map((j) => j.name)
      .sort();
    // 空振り防止 ── 検証 job を 1 つも見つけられていないなら検査になっていない
    // ⚠ **床は 2**(2026-09-11 に 4 から下げた)── 全量 smoke の 2 job が
    //    `smoke.yml` へ移った。⚠ 夜が見るのは **product の焼きと検品** と
    //    **Rust wasm / probe** の 2 つである。
    expect(others.length, '検証 job を見つけられていない').toBeGreaterThanOrEqual(2);
    // 🔴 needs から漏れた job の赤は**永久に台帳へ出ない**(step 版の
    //    「台帳は最後に置く」と同じ罠)。集合で突き合わせる ── 件数だけだと
    //    1 つ足して 1 つ落とす取り違えが通る
    expect([...ledger!.needs].sort(), 'needs と検証 job が食い違っている').toEqual(others);
  });

  it('🔴 台帳の job は cancel の晩も走り、判定を workflow に書いていない', () => {
    // 🔴 `!cancelled()` ではなく `always()` ── job が timeout で切られると
    //    **その job は cancelled** になるので、`!cancelled()` だと台帳ごと skip され、
    //    **いちばん記録が要る晩に何も書かない**(#695 の当の症状)
    expect(ledger!.ifExpr, '台帳が cancel の晩に skip される').toContain('always()');
    expect(ledger!.ifExpr, '台帳が cancel の晩に skip される').not.toContain(GUARD);
    const yml = readFileSync(YML, 'utf-8');
    // 🔴 渡すのは **needs**(job の結果)── `steps` に戻すと、台帳 job は
    //    **自分の step しか見えない**ので「毎晩 ✅ 全部緑」になる
    expect(yml, 'needs を渡していない').toContain('PKC3_NIGHTLY_STEPS: ${{ toJSON(needs) }}');
    expect(yml, 'steps を渡す形へ戻っている').not.toContain('toJSON(steps)');
    // 🔴 何を赤と数えるかは script 側(test が通る側)に置く ── workflow に
    //    `result === "failure"` と書くと、skipped / cancelled を緑と読む判定が
    //    **誰にも守られない**
    const run = ledger!.steps.find((s) => s.run.includes('scripts/nightly-red.mjs'))!.run;
    expect(run, '判定が workflow の中に書かれている').not.toContain('outcome');
    expect(run, '判定が workflow の中に書かれている').not.toContain('result');
    // ⚠ 権限が無いと API が 403 を返す ── script は例外で落ちるので静かではないが、
    //   「毎晩 1 つ余計に赤い job」が常態化する。宣言のほうを縛る
    const perms = /^permissions:\n((?:[ #].*\n)+)/m.exec(yml);
    expect(perms, 'permissions が読めない').not.toBeNull();
    expect(perms![1], 'issues: write が無い').toContain('issues: write');
  });

  /**
   * 🔴 **図の全数(22 種)は、環境変数の門で止まっていない**(2026-09-05)。
   *
   * ## 経緯
   *
   * 2026-08-29 から `PKC3_HEAVY=1` のときだけ走る形にしてあり、#713 でその
   * 「渡していること」を pin していた。⚠ ところが **PR gate では毎回 `skipped`**
   * になっており、CLAUDE.md「**`skipped` も赤に数える**(走らなかった =
   * 確かめていない)」に照らすと、マニュアルが 22 種を「そのまま書けます」と
   * 言っている主張は**配る前に 1 度も検められていなかった**。
   *
   * 🔑 実測(PR gate と同じ `chromium_headless_shell`):**5.4 秒**。
   *   CI のフル smoke は 3 shard で各 3.5〜3.9 分(job timeout 10 分)なので、
   *   増えるのは 1 shard に 8 秒 = **2% 未満**。「重い」は測っていない見積もりだった。
   *
   * ## ここが見るもの
   *
   * 🔑 **門を戻されたら落ちる**ようにする ── 速くしたい人が `test.skip` を 1 行
   *   足すと、gate は緑のまま 22 種が**誰にも焼かれなくなる**(いちばん気づけない形)。
   * ⚠ 3 つで 1 組:① spec が環境変数を読んでいない ② `test.skip` を持たない
   *   ③ **repo のどこも `PKC3_HEAVY` を渡していない**(nightly に step が残ったまま
   *   だと、同じ検査を夜に 2 度走らせることになる = 半端な移行を止める)。
   *
   * ⚠ **2026-09-09 訂正:「PR gate で走る」はもう事実ではない。** user 指示
   *   「**自動実行は禁止したはず / 約束では全て任意起動のはず**」で全量 smoke を
   *   `ci.yml` から出したので、22 種が焼かれるのは **夜(`nightly.yml`)** と
   *   **手で押した `smoke.yml`** である。🔑 **この検査が守る主張は変わらない** ──
   *   見ているのは「走る場所」ではなく「**回る回に、門で止まっていないこと**」。
   */
  it('🔴 図の全数は門を持たない(回る回では必ず焼かれる)', () => {
    const spec = readFileSync('tests/smoke/mermaid-all.smoke.spec.ts', 'utf-8');
    // ⚠ 空振り防止 ── spec そのものが在って、22 種を焼く主張を持っていること
    expect(spec, '図の全数の spec が読めない').toContain('MERMAID_FORMS');
    expect(spec, 'spec が環境変数の門を持っている(PR gate で skip される)').not.toContain(
      'process.env',
    );
    expect(spec, 'spec が test.skip を持っている(走らない = 確かめていない)').not.toContain(
      'test.skip(',
    );
    // ③ 渡す側が残っていないか(半端な移行を止める)
    expect(readFileSync(YML, 'utf-8'), `${YML} に PKC3_HEAVY が残っている`).not.toContain(
      'PKC3_HEAVY',
    );
    expect(
      readFileSync('.github/workflows/ci.yml', 'utf-8'),
      'ci.yml に PKC3_HEAVY が残っている',
    ).not.toContain('PKC3_HEAVY');
  });
});

/**
 * LibreOffice へ当てるパッチの**本数**が、workflow の主張と一致する(#117)。
 *
 * 🔴 workflow 側は `test "$n" -eq 3` と**実数で**書いてある(「2 本以上」だと
 * 1 本落としても気づけないため)。⚠ ところが**その数を直し忘れる**と、
 * 気づくのは **6 時間ビルドの中**である ── しかも「当たらなかった」ではなく
 * 「本数が違う」で落ちるので、原因は分かるが**転回を 1 つ捨てる**。
 * 🔑 ここで機械的に突き合わせれば、`npm test` の時点で分かる。
 *
 * ⚠ file 名指しで書かない ── `patch-*.py` を**数える**(CLAUDE.md
 * 「guard を file 名指しで書かない」)。
 */
describe('office-wasm のパッチ', () => {
  const YML = join(DIR, 'office-wasm-build.yml');
  const PATCH_DIR = 'build/office-wasm';

  /**
   * 🔴 **焼きの既定が、未リリースの alpha に戻っていないか**(2026-09-12)。
   *
   * ⚠ **実際に 14 日間そうなっていた** ── user 裁定 2026-08-29
   *   (「**LibreOffice は配る**…メジャー追従は既に我々のワーク」)で **26.8 を配ると決め、
   *   #511 を閉じた**のに、`lo_ref` の既定は `master`(= 27.2 alpha)のままだった。
   * 🔴 帰結は**静かな逆戻り**である:何も渡さずに焼くと alpha が建ち、
   *   それが `lo-wasm-dev`(**tag 使い回し**)を上書きし、office-pack を回した日に
   *   **user が未リリースの alpha を受け取る**。⚠ 2026-08-30 の 2 本は実際に
   *   この既定で焼かれている(配られてはいないので実害は出ていない)。
   * 🔑 だから**既定を機械で留める** ── 注記に「気をつける」と書くだけでは、
   *   次に触る人は字面が一致しないので気づけない
   *   (2026-09-09 に `pages.yml` で踏んだのと同じ型)。
   * ⚠ **alpha を禁じてはいない** ── `master` と**明示して渡す**のは自由である。
   *   ここが見るのは「**渡さなかったとき何が建つか**」だけ。
   */
  it('🔴 `lo_ref` の既定が未リリースの alpha ではない', () => {
    const yml = readFileSync(YML, 'utf-8');
    const m = /lo_ref:[\s\S]{0,900}?default: '([^']+)'/.exec(yml);
    // ⚠ 空振り防止 ── 入力が消えた / 字が変わったなら、下の比較は何も見ていない
    expect(m, '`lo_ref` の既定を引けない(入力の形が変わった?)').not.toBeNull();
    const ref = m![1]!;
    expect(ref, '既定が master(未リリースの alpha)に戻っている').not.toBe('master');
    // 🔑 **安定メジャーの枝の形**だけ通す(`libreoffice-NN-N`)
    expect(ref, `既定が安定メジャーの枝の形でない: ${ref}`).toMatch(/^libreoffice-\d+-\d+$/);
  });

  /**
   * workflow の中の「**glob で回して本数を主張する**」組を全部拾う。
   *
   * 🔴 初稿は `test "$n" -eq (\d+)` を **1 件だけ**取っていた(2026-08-13 に破れた)。
   * qtbase 用のループを足した瞬間、**先頭 1 件しか見ない**ので
   * 「qtbase の本数(1)」を「LO のパッチ本数(3)」と突き合わせて落ちる ──
   * ⚠ 検査そのものが、**対象が 1 組しか無い前提**で書かれていた。
   * 🔑 いまは **glob と主張を対にして全部**拾い、それぞれ実在数と突き合わせる。
   */
  function loops(): { glob: string; claimed: number }[] {
    const yml = readFileSync(YML, 'utf-8');
    const out: { glob: string; claimed: number }[] = [];
    const re = /for p in "\$GITHUB_WORKSPACE"\/build\/office-wasm\/([^;]+); do/g;
    for (const m of yml.matchAll(re)) {
      const rest = yml.slice(m.index + m[0].length);
      const claim = /test "\$n" -eq (\d+)/.exec(rest);
      expect(claim, `${m[1]} のループに本数の主張が無い`).not.toBeNull();
      out.push({ glob: m[1]!.trim(), claimed: Number(claim![1]) });
    }
    return out;
  }

  /** shell の glob(`patch-*.py`)を正規表現へ。 */
  function toRe(glob: string): RegExp {
    return new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  }

  it('🔴 workflow が主張する本数と、実在する数が glob ごとに一致する', () => {
    expect(existsSync(YML), `${YML} が無い`).toBe(true);
    const all = readdirSync(PATCH_DIR);
    const found = loops();
    // 空振り防止 ── ループが 1 つも見つからない形で「一致した」と言わない
    expect(found.length, 'パッチのループを 1 つも見つけられていない').toBeGreaterThan(1);
    for (const { glob, claimed } of found) {
      const files = all.filter((f) => toRe(glob).test(f));
      expect(files.length, `${glob} に当たる file が 1 本も無い`).toBeGreaterThan(0);
      expect(claimed, `${glob} = ${files.join(', ')} の ${files.length} 本`).toBe(files.length);
    }
  });

  /**
   * 🔴 **`emscripten_promise_await` の門は、焼いた `soffice.js` を置換する step で入る**(#1344、2026-10-05)。
   * ⚠ Qt の patch でも LO の patch でもない(Emscripten の library JS)ので、`qtbase-patch-*` / `patch-lo-*` の
   *   ループには載らない ── 消えても本数の検査は鳴らない。だから step を名指しで pin する。
   * 🔑 順: 置換は「実行一式を集める」の**後**で、当てる先は**配る一式**(`workdir/installation/…/soffice.js`)。
   *   `instdir` を直しても `make instsetoo_native` が集め直すので、前に当てると**集め直しで素通りする**。
   *   印(`pkc3PaGuard`)は同じ file で 1 度だけ入ったことを数える。
   * ⚠ 見るのは**実行する行**(`#` で始まる注釈は落とす)── 注釈に同じ字が在っても満たされない(§1 の 5 度目)。
   */
  it('🔴 soffice.js の promise_await の門が、集めた後に配る一式へ当たり、同じ file で印を 1 度だけ数えている', () => {
    const lines = readFileSync(YML, 'utf-8').split('\n');
    const code = lines.map((l, i) => ({ l, i })).filter(({ l }) => !/^\s*#/.test(l));
    const find = (re: RegExp, what: string): number => {
      const hits = code.filter(({ l }) => re.test(l));
      expect(hits.length, `${what}: 実行する行に ${hits.length} 件(1 件でない)`).toBe(1);
      return hits[0]!.i;
    };
    const collectAt = find(/^\s*- name: 実行一式を集める\(上流の install list\)\s*$/, '集める step');
    const targetAt = find(/^\s*target=~\/lo-core\/workdir\/installation\/LibreOffice\/emscripten\/soffice\.js\s*$/, '当てる先');
    const patchAt = find(/^\s*node "\$GITHUB_WORKSPACE"\/build\/office-wasm\/patch-soffice-js-promise-await\.mjs "\$target"\s*$/, '置換');
    const countAt = find(/^\s*test "\$\(grep -o 'pkc3PaGuard' "\$target" \| wc -l\)" -eq 1\s*$/, '印の数え');
    expect(targetAt, '当てる先が「集める」より前に在る').toBeGreaterThan(collectAt);
    expect(patchAt, '置換が当てる先の定義より前に在る').toBeGreaterThan(targetAt);
    expect(countAt, '印の数えが置換より前に在る').toBeGreaterThan(patchAt);
    // instdir 側へ当てる古い形が残っていないこと(残ると 2 度当てになり script が落ちる)
    expect(code.some(({ l }) => /patch-soffice-js-promise-await\.mjs ~\/lo-core\/instdir/.test(l)), 'instdir へ当てる行が残っている').toBe(false);
    expect(existsSync('build/office-wasm/patch-soffice-js-promise-await.mjs')).toBe(true);
  });

  /**
   * 🔴 **emsdk の `proxying.c` の順序を直す step は、configure の後・make の前に在り、実行する行で patch を呼ぶ**(#1408)。
   * ⚠ emsdk への patch は Qt の patch でも LO の patch でもない(`emsdk-patch-*`)ので、上の本数のループには載らない ──
   *   消えても本数の検査は鳴らない。だから step を名指しで pin する。
   * 🔑 順: 最終 link(make)が cache に無い libc を build するので、patch と **libc の削除は make の前**でなければならない
   *   (後だと、直す前の libc がそのまま link される)。
   * ⚠ 見るのは**実行する行**(`#` で始まる注釈は落とす)── 注釈に同じ字が在っても満たされない(§1 の 5 度目)。
   */
  it('🔴 emsdk の proxying.c の patch が configure の後・make の前で呼ばれ、libc の `-mt` archive を消している', () => {
    const lines = readFileSync(YML, 'utf-8').split('\n');
    const code = lines.map((l, i) => ({ l, i })).filter(({ l }) => !/^\s*#/.test(l));
    const find = (re: RegExp, what: string): number => {
      const hits = code.filter(({ l }) => re.test(l));
      expect(hits.length, `${what}: 実行する行に ${hits.length} 件(1 件でない)`).toBe(1);
      return hits[0]!.i;
    };
    const configureAt = find(/^\s*- name: configure\(Qt6\)\s*$/, 'configure step');
    const stepAt = find(/^\s*- name: emsdk の proxying\.c の順序を直す\(#1408\)\s*$/, 'emsdk patch step');
    const makeAt = find(/^\s*- name: make\s*$/, 'make step');
    const patchAt = find(/^\s*python3 "\$GITHUB_WORKSPACE"\/build\/office-wasm\/emsdk-patch-proxying\.py ~\/emsdk\/upstream\/emscripten\s*$/, 'patch の呼び出し');
    const rmAt = find(/^\s*rm -fv "\$libdir"\/libc-mt\*\.a "\$libdir"\/libc_optz-mt\*\.a\s*$/, 'libc の削除');
    expect(stepAt, 'patch の step が configure より前').toBeGreaterThan(configureAt);
    expect(makeAt, 'patch の step が make より後').toBeGreaterThan(stepAt);
    // 呼び出しと削除は、その step の中(make の前)で、patch が先・削除が後
    expect(patchAt).toBeGreaterThan(stepAt);
    expect(rmAt, '削除が patch より前').toBeGreaterThan(patchAt);
    expect(makeAt, '削除が make より後').toBeGreaterThan(rmAt);
    // 🔴 step に `if:` が無い。⚠ 直上の qtbase patch の step は `if: steps.c_qt.outputs.cache-hit != 'true'` なので、
    //    その形をコピーすると Qt の cache が当たった回に patch が走らない ── 診断は落とさないので、緑のまま未修正の一式ができる。
    const nextName = code.find(({ i }) => i > stepAt && /^\s*- name:/.test(lines[i]!));
    expect(nextName, '次の step が見つからない').toBeDefined();
    const block = code.filter(({ i }) => i >= stepAt && i < nextName!.i);
    expect(block.length, '空振り防止: step の塊が空').toBeGreaterThan(5);
    expect(block.filter(({ l }) => /^\s*if:/.test(l)).map(({ l }) => l), 'patch の step に if: が付いている').toEqual([]);
    // 消す先は libdir(cache/sysroot/lib/wasm32-emscripten)── 別の場所を消していないこと
    expect(code.some(({ l }) => /^\s*libdir=~\/emsdk\/upstream\/emscripten\/cache\/sysroot\/lib\/wasm32-emscripten\s*$/.test(l)), 'libdir の定義').toBe(true);
    // 🔑 実在し、qtbase / LO のどちらの glob にも当たらない名前(本数の pin を動かさない)
    expect(existsSync('build/office-wasm/emsdk-patch-proxying.py')).toBe(true);
    expect('emsdk-patch-proxying.py'.startsWith('patch-'), 'LO の glob に当たる').toBe(false);
    expect(/^qtbase-patch-.*\.py$/.test('emsdk-patch-proxying.py'), 'qtbase の glob に当たる').toBe(false);
  });

  /**
   * 🔴 **libc が patch の後に作り直されたことを、step が主張する**(#1408。診断から昇格、2026-10-08)。
   * ⚠ 診断のままだと、古い libc が残っても job が緑のまま ── 直したつもりで直っていない焼きを配れる。
   * 🔑 2 段で見る:
   *   (1) **実行する行**の pin(`#` で始まる注釈は落とす ── 注釈に同じ字が在っても満たされない、§1 の 5 度目)。
   *       名前・位置(make の後)・`if: ${{ !cancelled() }}`・4 つの `bad=1`・古い物の判定・stamp の検査・印の検査。
   *       当てた file の path は **emsdk-patch-proxying.py の `SRC` から引く**(手で綴りを書かない)。
   *   (2) **`run:` を本物の bash で走らせる** ── 字面の pin は 1 度も到達しない枝でも緑になる(§2)。
   *       偽の HOME に stamp / proxying.c / libc を作り、両方向(通る / 落ちる)を揃える。
   */
  describe('🔴 libc が patch の後に作り直されたことを確かめる step(#1408)', () => {
    const STEP_NAME = 'libc が patch の後に作り直されたことを確かめる(#1408)';
    const lines = readFileSync(YML, 'utf-8').split('\n');
    const nameAt = lines.findIndex((l) => l === `      - name: ${STEP_NAME}`);
    const nextAt = lines.findIndex((l, i) => i > nameAt && /^ {6}- name:/.test(l));
    const body = nameAt < 0 ? [] : lines.slice(nameAt, nextAt < 0 ? lines.length : nextAt);
    const runAt = body.findIndex((l) => /^ {8}run: \|\s*$/.test(l));
    // run の本文(10 字の字下げを落とす)
    const script = runAt < 0 ? '' : body.slice(runAt + 1).map((l) => l.replace(/^ {10}/, '')).join('\n');
    const code = script.split('\n');

    it('空振り防止: step が 1 つだけ在り、run の本文が取れている', () => {
      expect(lines.filter((l) => l.includes(`name: ${STEP_NAME}`)).length, 'step が 1 つでない').toBe(1);
      expect(runAt, 'run: | が見つからない').toBeGreaterThan(0);
      expect(code.length, 'run の本文が短すぎる').toBeGreaterThan(30);
      // 診断の名前が戻っていない
      expect(lines.some((l) => /^\s*- name: libc の作り直しを診断/.test(l)), '診断の名前が残っている').toBe(false);
    });

    it('make の後・「生成物が在ることを確かめる」の前に在り、前が落ちても走る', () => {
      const at = (re: RegExp): number => {
        const hits = lines.map((l, i) => ({ l, i })).filter(({ l }) => re.test(l));
        expect(hits.length, `${re}: ${hits.length} 件(1 件でない)`).toBe(1);
        return hits[0]!.i;
      };
      const makeAt = at(/^\s*- name: make\s*$/);
      const outAt = at(/^\s*- name: 生成物が在ることを確かめる\s*$/);
      expect(nameAt, 'make より後').toBeGreaterThan(makeAt);
      expect(nameAt, '生成物の検査より前').toBeLessThan(outAt);
      expect(body.filter((l) => /^\s*if:/.test(l)), 'if: が !cancelled() ただ 1 つ').toEqual([
        '        if: ${{ !cancelled() }}',
      ]);
    });

    it('実行する行が、stamp・印・古い物・新しい物の 4 つの門を持ち、赤で終わる', () => {
      const exec = code.filter((l) => !/^\s*#/.test(l));
      const has = (re: RegExp, what: string): void => {
        expect(exec.filter((l) => re.test(l)).length, `${what}: 実行する行に 1 件でない`).toBe(1);
      };
      has(/^set -euo pipefail$/, 'pipefail');
      has(/^shopt -s nullglob$/, 'nullglob');
      has(/^stamp=~\/\.pkc3-proxying-patched$/, 'stamp の path(patch step の touch と同じ)');
      // 🔑 当てた file は書き手(script)の `SRC` から引く
      const py = readFileSync('build/office-wasm/emsdk-patch-proxying.py', 'utf-8');
      const srcRel = /^SRC = "([^"]+)"$/m.exec(py)?.[1];
      expect(srcRel, 'emsdk-patch-proxying.py の SRC が読めない').toBeDefined();
      has(new RegExp(`^src=~/emsdk/upstream/emscripten/${srcRel!.replace(/[.+^${}()|[\]\\/]/g, '\\$&')}$`), '印を数える file');
      has(/^libdir=~\/emsdk\/upstream\/emscripten\/cache\/sysroot\/lib\/wasm32-emscripten$/, 'libdir');
      has(/^ {2}marks=\$\(grep -c 'PKC3-PROXYFINISH' "\$src" \|\| true\)$/, '印の行数');
      has(/^if \[ "\$marks" -lt 1 \]; then$/, '印が 1 行も無いと赤');
      has(/^if \[ -f "\$stamp" \]; then$/, 'stamp の存在(無ければ赤の枝)');
      // glob は 2 つに分ける(片方だけ無いのを「両方無い」と言わない)
      has(/^mt=\("\$libdir"\/libc-mt\*\.a\)$/, 'libc-mt の配列');
      has(/^optz=\("\$libdir"\/libc_optz-mt\*\.a\)$/, 'libc_optz-mt の配列');
      has(/^ {2}if \[ -f "\$stamp" \] && \[ "\$f" -nt "\$stamp" \]; then$/, '新しい物の判定(-nt)');
      has(/^if \[ "\$stale" -gt 0 \]; then$/, '古い物が 1 つでも在ると赤');
      has(/^if \[ "\$fresh" -lt 1 \]; then$/, '新しい物が 1 つも無いと赤');
      has(/^exit "\$bad"$/, '赤で終わる');
      expect(exec.filter((l) => /^\s*bad=1$/.test(l)).length, 'bad=1 が 4 つ(stamp / 印 / 古い / 新しい無し)').toBe(4);
      expect(exec.some((l) => /\|\| echo/.test(l)), '「無い」を握りつぶす || echo が戻っている').toBe(false);
      expect(exec.some((l) => /libc-mt\*\.a "\$libdir"\/libc_optz/.test(l)), '2 つの glob を 1 つの ls に渡す形が戻っている').toBe(false);
    });

    describe('run を bash で実際に走らせる(偽の HOME)', () => {
      const LIBDIR_REL = 'emsdk/upstream/emscripten/cache/sysroot/lib/wasm32-emscripten';
      const T0 = 1_700_000_000; // stamp の時刻(秒)
      interface Fx {
        stamp?: boolean;
        marker?: boolean;
        libs?: Record<string, number>; // 名前 → T0 からの差(秒)
      }
      const exec = (fx: Fx): { status: number | null; out: string } => {
        const home = mkdtempSync(join(tmpdir(), 'pkc3-libc-'));
        try {
          // 🔑 proxying.c の置き場は書き手(script)の `SRC` と同じ
          const py = readFileSync('build/office-wasm/emsdk-patch-proxying.py', 'utf-8');
          const srcRel = /^SRC = "([^"]+)"$/m.exec(py)![1]!;
          const srcFile = join(home, 'emsdk/upstream/emscripten', srcRel);
          const libDir = join(home, LIBDIR_REL);
          mkdirSync(join(srcFile, '..'), { recursive: true });
          mkdirSync(libDir, { recursive: true });
          writeFileSync(srcFile, fx.marker === false ? '// 印なし\n' : 'x(); // PKC3-PROXYFINISH\n');
          if (fx.stamp !== false) {
            writeFileSync(join(home, '.pkc3-proxying-patched'), '');
            utimesSync(join(home, '.pkc3-proxying-patched'), T0, T0);
          }
          for (const [name, d] of Object.entries(fx.libs ?? {})) {
            writeFileSync(join(libDir, name), '');
            utimesSync(join(libDir, name), T0 + d, T0 + d);
          }
          writeFileSync(join(home, 'step.sh'), script);
          const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', join(home, 'step.sh')], {
            env: { ...process.env, HOME: home },
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          return { status: r.status, out: `${r.stdout}${r.stderr}` };
        } finally {
          rmSync(home, { recursive: true, force: true });
        }
      };

      it('対照群: 新しい libc-mt だけ在る → 通る(= 通る形が在る)。無い側だけを言う', () => {
        const r = exec({ libs: { 'libc-mt.a': 100 } });
        expect(r.status, r.out).toBe(0);
        expect(r.out).toContain('作り直された:');
        expect(r.out).toContain('libc_optz-mt*.a: 0 件');
        expect(r.out).not.toContain('⚠ patch より古い');
      });

      it('新しい libc_optz-mt だけ在る(libc-mt は無い)→ 通る。無い側だけを言う', () => {
        const r = exec({ libs: { 'libc_optz-mt.a': 100 } });
        expect(r.status, r.out).toBe(0);
        expect(r.out).toContain('libc-mt*.a: 0 件');
      });

      it('変種が複数でも、全部新しければ通る', () => {
        const r = exec({ libs: { 'libc-mt.a': 5, 'libc-mt-debug.a': 5, 'libc_optz-mt.a': 5 } });
        expect(r.status, r.out).toBe(0);
      });

      it('🔴 新しい libc-mt が在っても、古い libc_optz-mt が 1 つ残れば赤', () => {
        const r = exec({ libs: { 'libc-mt.a': 100, 'libc_optz-mt.a': -100 } });
        expect(r.status, r.out).not.toBe(0);
        expect(r.out).toContain('⚠ patch より古い');
        expect(r.out).toContain('古い libc が 1 件残っている');
      });

      it('🔴 古い物だけ(新しい物が 1 つも無い)→ 赤。stamp と同時刻も「古い」側', () => {
        const r = exec({ libs: { 'libc-mt.a': -100 } });
        expect(r.status, r.out).not.toBe(0);
        const same = exec({ libs: { 'libc-mt.a': 0 } });
        expect(same.status, same.out).not.toBe(0);
      });

      it('🔴 libc が 1 つも無い → 赤(最終 link が作り直していない)', () => {
        const r = exec({ libs: {} });
        expect(r.status, r.out).not.toBe(0);
        expect(r.out).toContain('作り直された libc が 1 つも無い');
      });

      it('🔴 stamp が無い → 赤(libc が新しく見えても)', () => {
        const r = exec({ stamp: false, libs: { 'libc-mt.a': 100 } });
        expect(r.status, r.out).not.toBe(0);
        expect(r.out).toContain('stamp が無い');
      });

      it('🔴 proxying.c に印が無い → 赤(patch が当たっていない)', () => {
        const r = exec({ marker: false, libs: { 'libc-mt.a': 100 } });
        expect(r.status, r.out).not.toBe(0);
        expect(r.out).toContain('印(PKC3-PROXYFINISH)が 1 行も無い');
      });
    });
  });

  /**
   * 🔴 **qtbase のパッチは Qt の cache 鍵に入っていなければならない**(#134)。
   * ⚠ 入っていないと、パッチを足したのに**パッチ前の Qt が復元され**、
   *   当てたつもりで効かない ── workflow が同じ罠を別の箇所で注記している。
   */
  it('🔴 qtbase のパッチが Qt の cache の鍵に含まれる', () => {
    const yml = readFileSync(YML, 'utf-8');
    const keys = [...yml.matchAll(/^\s*key: (.+)$/gm)].map((m) => m[1]!);
    // 🔑 **LO の ccache(`ccache-lo-…`)はここに含めない**(#1344、2026-10-05)。
    //    Qt の build 自体は patch で変わるので Qt の cache は patch で分けるのが正しいが、
    //    LO の ccache は depend mode を切った(下の test)ので patch で分けると
    //    **Qt patch 1 行で LO が全量 compile になる**(3.6 時間)。
    const qtKeys = keys.filter((k) => /^qt-/.test(k));
    expect(qtKeys.length, 'Qt の鍵が見つからない').toBeGreaterThan(0);
    for (const k of qtKeys) {
      expect(k, `鍵が qtbase パッチを見ていない: ${k}`).toContain('qtbase-patch-');
    }
  });

  /**
   * 🔴 **LO の ccache は depend mode を切り、鍵に Qt の patch の hash を入れない**
   * (#1344、2026-10-05)。
   *
   * ⚠ 2 つで 1 組である ── 鍵から patch を外すだけだと、depend mode が
   *   `-isystem` の Qt header の変更を取りこぼす(2026-08-10 の事故)ので
   *   **古い Qt で compile した `.o` が出る**。逆に depend mode を切っただけだと、
   *   鍵が patch で分かれたままで **LO 全量 compile** が残る。
   * 🔑 見るのは**実行する行**だけ ── 注釈(`#` の行)に同じ字が在るので、
   *   落としてから当てる(注釈に満たされないため)。
   */
  describe('LO の ccache(#1344)', () => {
    const code = (): string =>
      readFileSync(YML, 'utf-8')
        .split('\n')
        .filter((l) => !/^\s*#/.test(l))
        .join('\n');

    it('🔴 distro conf が `--enable-ccache=nodepend` を持つ', () => {
      const y = code();
      const conf = /cat > distro-configs\/PKC3WASM-Qt6\.conf <<'CONF'\n([\s\S]*?)\n\s*CONF\n/.exec(y);
      // ⚠ 空振り防止 ── conf の塊そのものを引けていること(形が変わったら下は何も見ない)
      expect(conf, 'distro conf の heredoc を引けない').not.toBeNull();
      expect(conf![1]).toContain('--disable-qt5');
      expect(conf![1]!.split('\n').map((l) => l.trim())).toContain('--enable-ccache=nodepend');
    });

    it('🔴 LO の ccache の鍵(key 2 + restore-keys 1)は `-nd-` で始まり、qtbase patch の hash を含まない', () => {
      const y = code();
      const lines = y.split('\n').filter((l) => /ccache-lo-qt6-/.test(l));
      // ⚠ 空振り防止 ── 復元の key / restore-keys / 保存の key で 3 回出ること
      //   (「含まない」は無いことの主張なので、探す行が 0 件でも通ってしまう)
      expect(lines.length, 'LO の ccache の鍵の行が 3 つでない').toBe(3);
      expect(y.split('ccache-lo-qt6-nd-').length - 1, '`ccache-lo-qt6-nd-` が 3 回出ない').toBe(3);
      for (const l of lines) {
        expect(l, `鍵が -nd- で始まらない(depend mode 時代の cache を復元する): ${l}`).toMatch(
          /ccache-lo-qt6-nd-/,
        );
        expect(l, `LO の ccache の鍵に Qt patch の hash が入っている: ${l}`).not.toContain(
          'qtbase-patch',
        );
      }
      // 🔑 Qt 自身の鍵は別物で、patch の hash を持ったまま(上の test)
      expect(y).toContain("hashFiles('build/office-wasm/qt-wasm-configure.args', 'build/office-wasm/qtbase-patch-*.py')");
    });
  });

  /**
   * ⚠ qtbase のパッチは **Qt をビルドする前**に当たること(後では意味が無い)。
   *
   * 🔴 初稿は `indexOf('qtbase-patch-*.py')` で位置を採ったが、**cache 鍵のほうに
   * 当たっていた**(鍵は file の上のほうに在るので、step をどこへ動かしても
   * 常に「前」になる)── **代替物に満たされる条件**だった(CLAUDE.md)。
   * 🔑 いまは**実行する行そのもの**(`for p in …qtbase-patch-*.py`)で採る。
   */
  it('🔴 qtbase のパッチは Qt のビルドより前に当たる', () => {
    const yml = readFileSync(YML, 'utf-8');
    const patchAt = yml.indexOf('/qtbase-patch-*.py; do');
    const buildAt = yml.indexOf('- name: Qt6 wasm ビルド');
    expect(patchAt, 'qtbase のパッチを実行するループが無い').toBeGreaterThan(-1);
    expect(buildAt, 'Qt6 wasm ビルドの step が無い').toBeGreaterThan(-1);
    expect(patchAt, 'ビルドより後に当てている').toBeLessThan(buildAt);
    // ⚠ 当てる先が qtbase であること(`~/lo-core` を渡すと「src/plugins が無い」で落ちる)
    const loop = yml.slice(patchAt, patchAt + 400);
    expect(loop, 'qtbase 以外へ当てている').toContain('~/qtbase');
  });

  /**
   * 🔴 **頼んだモジュールと、確かめる grep の釣り合い**(#145)。
   *
   * 上流 `configure.ac` の `--with-wasm-module` 既定は **`'calc writer'`** で、
   * 渡さないと Impress は**一式に 1 file も入らない**(実測: `simpress` 0 / `sdraw` 0)。
   * ⚠ しかも**入らなかったことは静かである** ── user から見ると「開こうとしても
   * 無反応」でしかなく、ビルドは緑のまま通る。
   *
   * だから configure の step は、頼んだモジュールごとに
   * 「落とされていない」(`ENABLE_WASM_STRIP_… =` が空)を確かめている。
   * 🔑 ここで縛るのは**その釣り合い**である ── モジュールを 1 つ足して
   * grep を足し忘れると、**確かめないまま焼く**ことになる
   * (CLAUDE.md「片側を直したら、対称の反対側を必ず疑う」)。
   */
  /**
   * 🔴 **頼んだ UI 言語と、確かめる検品の釣り合い**(#158)。
   *
   * ⚠ `--with-lang` は**渡していなかった** ── LO の既定は en-US だけなので、
   * **日本語 UI が 1 file も入っていなかった**(日本語フォントは入れてあったので
   * 「描画は日本語・UI は英語」という食い違いになり、user が実機で気づいた)。
   * 🔑 縛るのは**釣り合い**である ── 言語を足したら
   * ① 構成に入ったか(`WITH_LANG`)② **配る物に入ったか**(metadata の件数)
   * の 2 段を必ず持つ。⚠ ①だけだと #145 と同じ轍(渡したのに入っていない)。
   */
  it('🔴 頼んだ UI 言語は、構成と配る物の 2 段で確かめている', () => {
    const yml = readFileSync(YML, 'utf-8');
    const m = /--with-lang=([^\n]*)/.exec(yml);
    expect(m, 'configure が --with-lang を渡していない').not.toBeNull();
    const langs = m![1]!.trim().split(/\s+/).filter(Boolean);
    // 空振り防止 ── 1 つも読めていない形で「全部確かめた」と言わない
    expect(langs.length, '言語を 1 つも読めていない').toBeGreaterThan(0);
    expect(langs, '既定の en-US を落としている').toContain('en-US');
    /**
     * 🔴 **日本語を配ることそのものを縛る**(#158)。
     * ⚠ 上の釣り合いだけでは **`ja` を外す変異が生き延びる**(実測)──
     * 「頼んだ言語には検品が在る」は、**1 つも頼まなければ真**である。
     * user が実機で困ったのは「UI が英語」なので、**要件のほうを pin する**。
     */
    expect(langs, '日本語 UI を配らない構成になっている').toContain('ja');

    for (const lang of langs) {
      if (lang === 'en-US') continue; // 既定なので検品は要らない
      // ① 構成の途中経過は **assert しない**(2026-08-14 に訂正)。
      // ⚠ ここは 3 回続けて「**達成できると確かめていない結果**」を後条件に固めた場所で
      //    ある ── `WITH_LANG` に `ja`(wasm では変数ごと別 file)→
      //    `--disable-wasm-strip-locales`(上流に無い option)→
      //    `ENABLE_WASM_STRIP_LOCALES=$`(**死に変数**。上流全体で読み手ゼロ、
      //    かつ `configure.ac:1301` が `enable_wasm_strip=yes` を無条件に上書きする)。
      //    どれも「渡せばこうなるはず」を pin しており、落ちたとき
      //    「実装が悪いのか、期待が間違いか」が区別できなかった。
      // 🔑 **未確認は診断で出す**。構成の実体(`config_host_lang.mk`)は印字して次の回転で
      //    読む ── 通ったのを見てから後条件へ昇格させる。
      expect(yml, '構成の実体(config_host_lang.mk)を診断に出していない').toContain(
        'cat config_host_lang.mk',
      );
      // 🚫 死に変数への guard を**戻さない**ための等値 pin(直したら消さないと落ちる形)。
      expect(yml, '効かないと分かっている guard が戻っている').not.toContain(
        "grep -q '^export ENABLE_WASM_STRIP_LOCALES=$' config_host.mk",
      );
      // 🚫 `--disable-wasm-strip` は Emscripten では上書きされて効かない(上記)。
      //    ⚠ 仮に効いたら `enable_dynamic_loading` まで戻ってリンクしない。
      // 🔴 **見るのは distro conf の中だけ**(2026-08-14、この 1 行で実際に踏んだ)。
      //    file 全体で `not.toContain` すると、**上の解説コメントに満たされて必ず落ちる**
      //    ── CLAUDE.md §1「検査の範囲を、自分が書いた場所に限定する」の
      //    (`SAFE_HEAP` の件と)**同じ罠**である。渡す行は heredoc の中にしか無い。
      const conf = /cat > distro-configs\/PKC3WASM-Qt6\.conf <<'CONF'\n([\s\S]*?)\n\s*CONF\n/.exec(
        yml,
      );
      expect(conf, 'distro conf の heredoc が読めない ── 検査が空振りしている').not.toBeNull();
      expect(conf?.[1], '効かない --disable-wasm-strip が distro conf に戻っている').not.toContain(
        '--disable-wasm-strip',
      );
      // 空振り防止 ── heredoc を本当に読めているか(読めていれば必ずこれが在る)
      expect(conf?.[1], 'heredoc の抜き出しが壊れている').toContain('--with-lang=');
      /**
       * 🔴 **テンプレートを建てる指示が消えていない**(#591)。
       *
       * ⚠ 渡さないと、上流の `configure.ac:3634-3639` が iOS / Android / **Emscripten** で
       *   `WITH_TEMPLATES` を空にし、`extras/Package_tplpresnt.mk` は `else` 側の
       *   `gb_Package_add_empty_directory` だけを走らせる ──
       *   🔑 **フォルダは作られて中身が 0 件**になり、Impress の「Select a Template」が
       *   **空の一覧**を出す(それが #591 の症状だった)。
       * ⚠ **消えても焼きは通る**(make は止まらない)ので、鳴る計器はここしか無い。
       * ⚠ **heredoc の中だけ**を見る ── file 全体で探すと、上の解説コメントに満たされる。
       */
      expect(conf?.[1], 'テンプレートを建てる --with-templates=yes が消えている').toContain(
        '--with-templates=yes',
      );
      // ② 🔴 **配る物に入ったか**(0 件なら落とす)
      // 🔑 観測点は**代替物で満たせない形**にする(2026-08-14 に絞り込んだ)──
      //    `/ja/` だけだと無関係な path(フォント等)に満たされる。見るのは
      //    **翻訳の実体**(`.mo`)と**言語の登録**(Langpack)で、これは別の機構なので
      //    **両方**要る(片方だけでも UI は英語のまま出荷される)。
      expect(yml, `${lang} の翻訳が配る物に入ったことを確かめていない`).toContain(
        `program/resource/${lang}/LC_MESSAGES/[A-Za-z0-9_]*\\.mo`,
      );
      expect(yml, `${lang} の言語登録が配る物に入ったことを確かめていない`).toContain(
        `Langpack-${lang}\\.xcd`,
      );
    }
  });

  it('🔴 頼んだ wasm モジュールは、全部「落とされていない」ことを確かめている', () => {
    const yml = readFileSync(YML, 'utf-8');
    const m = /--with-wasm-module=([^\n]*)/.exec(yml);
    expect(m, 'configure が --with-wasm-module を渡していない').not.toBeNull();
    const modules = m![1]!.trim().split(/\s+/).filter(Boolean);
    // 空振り防止 ── 1 つも読めていない形で「全部確かめた」と言わない
    expect(modules.length, 'モジュールを 1 つも読めていない').toBeGreaterThan(0);

    /** `configure.ac:4374-4389` の case が空にする変数。 */
    const STRIP_VAR: Record<string, string> = {
      calc: 'ENABLE_WASM_STRIP_CALC',
      writer: 'ENABLE_WASM_STRIP_WRITER',
      impress: 'ENABLE_WASM_STRIP_BASIC_DRAW_MATH_IMPRESS',
    };
    for (const mod of modules) {
      const v = STRIP_VAR[mod];
      expect(v, `知らないモジュール "${mod}"(configure.ac の case に無い)`).toBeDefined();
      // ⚠ `=$` まで含めて見る ── 「変数名が在る」だけでは TRUE でも通ってしまう
      expect(yml, `${mod} を頼んでいるのに、落とされていないことを確かめていない`).toContain(
        `grep -q '^export ${v}=$' config_host.mk`,
      );
    }
  });
});

/**
 * 🔴 **PR gate は速い lane だけ**(2026-08-18 → 2026-09-09)。
 *
 * ⚠ 2026-08-18 の時点では smoke が `verify` に同居しており、
 * `playwright install --with-deps` が **22 秒 / 291 秒 / 390 秒**(3 回測った)と
 * ぶれるせいで、**10 分の speed budget を 2 度踏んで job ごと cancel** された ──
 * 緑だったはずの PR が赤に見えた。だから別 job へ割った。
 *
 * 🔴 **2026-09-09、その smoke ごと PR gate から出した**(user 指示。不可侵):
 *
 * > 「**自動CIにフルスモークテスト入ってない？/ 自動実行は禁止したはず /
 * >   約束では全て任意起動のはず**」
 *
 * 🔑 だからこの describe が守る主張は 2 つある:
 *   ① **遅い install が速い lane の budget を食わない**(2026-08-18 の教訓 ──
 *      job 数だけ数えても、install が verify に戻れば素通りするので形で書く)
 *   ② 🔴 **全量 smoke は push / PR では起動しない**(2026-09-09 の指示)
 */
describe('PR gate の形(2026-08-18 / 2026-09-09)', () => {
  /**
   * ⚠ **コメントを落としてから見る**(1 稿目で踏んだ)。job の切り出しは
   * 「次の job の見出しまで」なので、**次の job の直前に置いた解説コメント**が
   * 前の job の本文に入る ── そこに `playwright install` と書いてあるだけで
   * 「速い lane に戻っている」と判定していた(CLAUDE.md §1「注釈が検査を満たす」)。
   */
  const codeOnly = (text: string): string =>
    text
      .split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n');
  const CI = codeOnly(readFileSync(join(DIR, 'ci.yml'), 'utf8'));
  /** 🔴 全量 smoke の置き場(2026-09-09 に `ci.yml` から出した ── 任意起動だけ)。 */
  const SMOKE = codeOnly(readFileSync(join(DIR, 'smoke.yml'), 'utf8'));
  /** job 名 → その job の本文(次の job の見出しまで)。 */
  const jobsOf = (text: string): Map<string, string> => {
    const body = text.slice(text.indexOf('\njobs:'));
    const out = new Map<string, string>();
    const re = /\n {2}([A-Za-z0-9_-]+):\n/g;
    const heads = [...body.matchAll(re)];
    for (let i = 0; i < heads.length; i += 1) {
      const start = heads[i]!.index! + heads[i]![0].length;
      const end = i + 1 < heads.length ? heads[i + 1]!.index! : body.length;
      out.set(heads[i]![1]!, body.slice(start, end));
    }
    return out;
  };

  it('🔴 遅い `playwright install` は smoke 側だけに在る(速い lane の budget を食わない)', () => {
    const jobs = jobsOf(CI);
    // 空振り防止 ── 切り出しが壊れて 1 job も取れていない形で「一致 0 件」と言わない
    /**
     * ⚠ **`audit` を足した**(2026-09-04)── registry が遅い日に 2 分 05 秒を食い、
     *   `npm ci` の 5 分と合わせて `verify` の 10 分を使い切っていた。
     *   🔑 分けると並列に走るので**壁時計は伸びず**、赤が出たときに
     *   「依存の話か、コードの話か」が **job の名前で分かる**(1 job = 1 主張)。
     */
    expect([...jobs.keys()], 'job の切り出しが壊れている').toEqual(['audit', 'static', 'unit', 'verify']);
    // ⚠ 空振り防止 ── 本文が取れていない形で「含まない」と言わない(下の 2 つは
    //   `not.toContain` なので、空文字でも通ってしまう)
    expect(jobs.get('static'), 'static の本文が取れていない').toContain('npm run typecheck');
    for (const name of ['static', 'unit', 'verify']) {
      expect(jobs.get(name), `${name} の本文が取れていない`).toBeTruthy();
      expect(jobs.get(name), `遅い install が速い lane(${name})へ戻っている`).not.toContain(
        'playwright install',
      );
      expect(jobs.get(name), `smoke が速い lane(${name})へ戻っている`).not.toContain('test:smoke');
    }
    // 🔴 移した先に install が在る(出しただけで壊れていないこと)
    expect(jobsOf(SMOKE).get('smoke'), 'smoke.yml に install が無い').toContain(
      'playwright install',
    );
  });

  /**
   * 🔴 **全量 smoke は「押したときだけ」走る**(user 指示 2026-09-09。不可侵)。
   *
   * > 「**自動CIにフルスモークテスト入ってない？/ 自動実行は禁止したはず /
   * >   約束では全て任意起動のはず**」
   *
   * ⚠ 直す前は `ci.yml` の `smoke` job が **PR への push / main への push のたび**に
   *   全量を回していた ── 同じ日の「**改修一件で増えるテストが毎ターンの負荷に
   *   積み上がる / o(n2) を回避しろ**」の CI 側の実体である。
   *
   * 🔑 **見るのは file 名ではなく「引き金」である**(CLAUDE.md「guard を file 名指しで
   *   書かない」)── `ci.yml` に戻す形だけを止めても、`pages.yml` や新しい file に
   *   書けば素通りする。だから **`test:smoke` を実行する workflow を全数走査**して、
   *   その `on:` が **`workflow_dispatch` だけ**であることを見る。
   *
   * 🔴 **`schedule` も自動起動である**(user 指示 2026-09-11 で確定):
   *
   * > 「**フルスモークCIを自動起動しないように設定しろ**」
   *
   * ⚠ 2026-09-09 のこの test には、私が書いた carve-out が在った ──
   *   「⚠ `schedule` は落とさない ── 夜は user 自身が決めた重い検証の受け皿であり、
   *   毎ターンの負荷ではない」。🔴 **これが誤りだった。** 禁止の目的は
   *   「**押していないのに全量が走らない**」ことなので、**夜は押していない側**である。
   * 🔑 CLAUDE.md「戒めには何のための禁止かを書く」の**読む側の失敗**である ──
   *   目的(押していない全量を止める)ではなく**対象**(push / PR)で書いたので、
   *   同じ目的に当たる 3 つ目の引き金を、自分で例外にしてしまった。
   * ⚠ 夜から消えた 2 つ(2 つのブラウザの突き合わせ / product 版の全量)は
   *   **`smoke.yml` の入力になっている** ── 減らしたのではなく、押したときだけにした。
   *
   * ⚠ 見るのは**実行する行**(`codeOnly`)── この test の解説にも、workflow の
   *   注記にも `test:smoke` の字が在るので、コメントを落とさないと必ず落ちる。
   */
  it('🔴 全量 smoke は自動では起動しない(押したときだけ)', () => {
    let seen = 0;
    for (const file of readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f))) {
      const text = codeOnly(readFileSync(join(DIR, file), 'utf8'));
      /**
       * 🔴 **全量を回す口は、名前が 1 つではない**(2026-09-16、#993 で足した)。
       *
       * ⚠ 直す前の検出は `test:smoke` の字だけを見ていた ── ところが
       *   `npm run smoke:record`(表を作り直すために **全 spec を 1 本ずつ**回す)は
       *   `npx playwright test` を直に叩くので、**その字を 1 つも持たない**。
       * 🔴 つまり「全量を回す workflow」を新しく足しても、**この門は数えなかった**。
       * 🔑 禁止の目的は「**押していないのに全量が走らないこと**」なので、
       *   見るのは**字ではなく「全量が走るか」**である ── だから口を数え上げる。
       * ⚠ これは同じ file の 2026-09-11 の失敗(目的ではなく対象で書いたので、
       *   3 つ目の引き金を自分で例外にした)の**繰り返しになりかけた**所である。
       */
      const runsEverything = ['test:smoke', 'smoke:record'].some((w) => text.includes(w));
      if (!runsEverything) continue;
      seen += 1;
      const head = text.slice(text.indexOf('\non:'), text.indexOf('\njobs:'));
      expect(head, `${file}: on: の塊が読めていない`).toContain('workflow_dispatch');
      // 🔴 **3 つとも「押していない」側である**(schedule を含む)
      for (const trigger of ['push:', 'pull_request:', 'schedule:'])
        expect(head, `${file} が ${trigger} で全量 smoke を自動起動する`).not.toContain(trigger);
    }
    // ⚠ 空振り防止は**等値**にする ── 「1 件以上」だと、全量を回す口が
    //   1 つ増えても気づけない(増やすなら、ここを直しながら考えること)
    // 🔑 いまの 2 つ:`smoke.yml`(全量を回す)/ `smoke-map.yml`(表を作り直すために
    //   全 spec を 1 本ずつ回す。#993)── どちらも `workflow_dispatch` だけである
    expect(seen, '全量を回す workflow の数が変わった(いまは smoke.yml と smoke-map.yml)').toBe(2);
  });

  /**
   * 🔴 **夜から全量 smoke が消えている**(user 指示 2026-09-11)。
   *
   * ⚠ 上の全数走査は「`test:smoke` を持つ workflow」しか見ないので、
   *   **夜から消えたこと自体は 1 つも主張していない** ── `nightly.yml` に
   *   戻した瞬間、上の test は「seen が 2 になった」で落ちるが、
   *   ⚠ **落ちる理由が「数が変わった」としか出ない**(どこへ戻ったか読めない)。
   * 🔑 だから夜を名指しで見る ── 落ちたときに **file の名前で**分かる。
   * ⚠ そして**空振り防止**に「夜が今も何かを回していること」を併せて見る
   *   (`nightly.yml` を空にしても「smoke が無い」は真になる)。
   */
  it('🔴 夜は全量 smoke を回さない(焼きと検品と probe だけ)', () => {
    const night = codeOnly(readFileSync(join(DIR, 'nightly.yml'), 'utf8'));
    expect(night, '夜に全量 smoke が戻っている(押したときだけ = smoke.yml)').not.toContain(
      'test:smoke',
    );
    // ⚠ 空振り防止 ── 夜が空になっていない(消したのは smoke だけである)
    expect(night, '夜が product を焼かなくなった').toContain('VITE_PKC_KIND=product');
    expect(night, '夜が検品しなくなった').toContain('check-dist.mjs product');
    expect(night, '夜が probe を回さなくなった').toContain('tests/probe/');
  });

  /**
   * 🔴 **shard は「全部で 1 つ」でなければならない**(2026-08-28)。
   *
   * ⚠ 2026-08-19 の cancel は `playwright install` が遅い回だったが、
   *   **2026-08-28 の cancel は smoke 本体**だった(install 30 秒 /
   *   smoke 9 分 25 秒 → 10 分の job timeout)。⚠ **再実行では直らない**ので、
   *   2 つの runner に割って並べた。
   *
   * 🔑 守る主張は「**割っても 1 件も減らない**」である ── ⚠ 数字がずれると
   *   **落ちた test が誰にも走らないまま緑になる**(いちばん質の悪い形):
   *   `shard: [1]` に減らす / `--shard=1/3` にする / 片方の行を消す。
   * ⚠ **`n/N` の N と、matrix の個数が一致していること**まで見る ──
   *   片方だけ直すのがまさに事故の形である。
   */
  it('🔴 smoke の shard は、全部合わせて全量になる', () => {
    // ⚠ 2026-09-09: 見る先が `ci.yml` から `smoke.yml` へ移った(任意起動)。
    //   守る主張は同じ ── **割っても 1 件も減らない**。
    // ⚠ 2026-09-11: 夜から引っ越した `smoke_chromium` が増えたので、
    //   **全量を回す job を数え上げて 1 つずつ**見る(代表 1 つだけ見ると、
    //    増えた側が静かに `shard: [1]` でも通る ── CLAUDE.md §7)。
    const smokeJobs = [...jobsOf(SMOKE)].filter(([, body]) => body.includes('test:smoke'));
    expect(smokeJobs.map(([n]) => n), '全量を回す job の顔ぶれが変わった').toEqual([
      'smoke',
      'smoke_chromium',
    ]);

    for (const [name, smoke] of smokeJobs) {
      const list = /shard:\s*\[([^\]]+)\]/.exec(smoke);
      expect(list, `${name}: matrix.shard の一覧が無い(割るのをやめた?)`).not.toBeNull();
      const shards = list![1]!.split(',').map((x) => Number(x.trim()));
      expect(shards, `${name}: shard の番号が数字でない`).not.toContain(NaN);

      const uses = [...smoke.matchAll(/--shard=\$\{\{\s*matrix\.shard\s*\}\}\/(\d+)/g)];
      expect(uses.length, `${name}: \`--shard=\${{ matrix.shard }}/N\` が 1 か所に無い`).toBe(1);
      const total = Number(uses[0]![1]);

      // 🔴 ここが本題:matrix の個数 = 分母
      expect(shards.length, `${name}: matrix は ${shards.length} 個なのに分母は ${total}`).toBe(
        total,
      );
      // ⚠ 番号は 1..N が 1 つずつ(重複・抜けを落とす)
      expect([...shards].sort((a, b) => a - b)).toEqual(
        Array.from({ length: total }, (_, i) => i + 1),
      );

      // ⚠ 片方が落ちても**もう片方を最後まで走らせる**(走らなかった shard は
      //    「確かめていない」であって「緑」ではない ── 2026-08-17 の nightly)
      expect(smoke, `${name}: fail-fast を切っていない`).toContain('fail-fast: false');
      // ⚠ tripwire は残す(割ったのは budget を上げないためである)
      expect(smoke, `${name}: 速度予算の tripwire が消えている`).toContain('timeout-minutes: 10');
    }
  });

  /**
   * 🔴 **2 つ目のブラウザは「押したときだけ」走る**(2026-09-11)。
   *
   * ⚠ 夜から引っ越したので、**既定のまま押すと 1 つのブラウザしか回らない** ──
   *   そこを黙って既定 ON にすると、押すたびに倍の時間がかかる(そして
   *   「毎ターンの負荷」が別の形で戻る)。
   * 🔑 だから `if:` で入力に紐づけ、**既定は headless_shell 片方**にする。
   * ⚠ ここが壊れると「両方で確かめた」という**嘘の主張**が残るので、
   *   入力の選択肢に `both` が在ることまで見る(選べないと突き合わせ自体ができない)。
   */
  it('🔴 2 つのブラウザの突き合わせは、入力で選んだときだけ走る', () => {
    const jobs = jobsOf(SMOKE);
    expect(jobs.get('smoke_chromium'), '2 つ目のブラウザの job が無い').toContain(
      "inputs.browser == 'both'",
    );
    // ⚠ 既定側も条件を持つ(`chromium` だけを選んだときに 2 周させない)
    expect(jobs.get('smoke'), '既定の job が入力を見ていない').toContain("inputs.browser !=");
    const head = SMOKE.slice(SMOKE.indexOf('\non:'), SMOKE.indexOf('\njobs:'));
    expect(head, '突き合わせを選ぶ口が無い').toContain('[headless_shell, chromium, both]');
    // 🔴 既定は片方 ── 押すたびに倍かかる形にしない
    expect(head, '既定が片方のブラウザでない').toContain('default: headless_shell');
  });

  it('🔴 検査を回す job(audit / static / unit)は並列(直列にすると budget の問題が解けない)', () => {
    const jobs = jobsOf(CI);
    for (const name of ['audit', 'static', 'unit']) {
      const body = jobs.get(name);
      expect(body, `${name} の本文が取れていない(空振り)`).toBeTruthy();
      expect(body, `${name} に needs が付いている(直列になっている)`).not.toContain('needs:');
      expect(body, `${name} に速度予算の tripwire が無い`).toContain('timeout-minutes: 10');
    }
    // 集約の `verify` だけが needs を持つ(検査は回さないので予算は短い)
    expect(jobs.get('verify'), 'verify が集約になっていない').toContain('needs: [static, unit]');
  });
});

/**
 * 🔴 **可搬単一 HTML の雛形は「検品の後」に足す**(#400 段④)。
 *
 * ⚠ `dist` の中に混ぜると 🔴 **SW の precache に載る** ── 一覧は build 時に
 *   作られるので、build の後に置けば載らないが、build の中に入れると
 *   **全 user が 7 MB を先に落とす**(設計 doc が名指しで戒めている)。
 *
 * 🔑 だから見るのは「在るか」ではなく **順番**である。
 *
 * 🔴 **ただし順番だけでは足りなかった**(2026-08-29、本番配布を止めて分かった)。
 * ⚠ ここには「検品の主張が 6.5 MB ぶんずれる」も理由として書いてあったが、
 *   **それは順番では守れない** ── `release.yml` は自分の検品の後に雛形を zip へ
 *   足し、`pages.yml` は**その zip を展開して検品する**ので、v3.2.0 の配布が
 *   落ちた(run 33256868235)。いまは検品の規則(`scripts/dist-inspect.mjs`)が
 *   雛形を名前で知り、**別立ての予算**で見る(`tests/dist-inspect.test.ts`)。
 * 🔑 教訓:**「順番で守っている」と書いたら、その順番を守れない読み手が
 *   居ないかを数える**(ここでは「zip を展開して検品する側」が居た)。
 * ⚠ そして**両方の配り先**を見る ── 片方だけだと
 *   「dev では書き出せるのに本番では 404」という、いちばん気づけない形になる。
 */
/**
 * 🔴 **焼きたての product だけ `manual.html` の実在を要求する**(#648 💭)。
 *
 * ⚠ `release.yml` / `nightly.yml` は build 直後の dist を検品する ── ここに旗が無いと、
 *   plugin が外れた版をそのまま release できる(product は PR gate が触らない別成果物)。
 * ⚠ `pages.yml` の product の検品は**過去の release の zip** ── ここに旗が付くと、
 *   段②より前の版(v3.2.0)が落ちて `/dev/` の更新まで止まる(2026-08-29 と同じ形)。
 * 🔑 見るのは**実行する行**(`check-dist.mjs product` を含む行)── コメントに満たされない。
 */
describe('#648 💭 ── manual.html の実在を要求する経路', () => {
  const productLines = (file: string): string[] =>
    readFileSync(join(DIR, file), 'utf-8')
      .split('\n')
      .filter((l) => !l.trim().startsWith('#') && l.includes('check-dist.mjs product'));

  for (const file of ['release.yml', 'nightly.yml']) {
    it(`${file}: 焼きたての product の検品に --require-manual が付いている`, () => {
      const lines = productLines(file);
      expect(lines, `${file} に product の検品が無い(空振り)`).toHaveLength(1);
      expect(lines[0], '旗が無い(plugin が外れた版を release できる)').toContain('--require-manual');
    });
  }

  it('pages.yml: 過去の zip の検品には付いていない(v3.2.0 を落とさない)', () => {
    const lines = productLines('pages.yml');
    expect(lines, 'pages.yml に product の検品が無い(空振り)').toHaveLength(1);
    expect(lines[0]).not.toContain('--require-manual');
  });

  it('🔴 旗の綴りが check-dist.mjs の受け口と同じ', () => {
    const cli = readFileSync('scripts/check-dist.mjs', 'utf-8');
    expect(cli).toContain("'--require-manual'");
  });
});

/**
 * 🔴 **`precache.json` の実在も、焼きたてだけが要求する**(2026-09-09)。
 *
 * ⚠ これは 1 つ上の #648 💭 と**同じ罠を、別の file で踏んだ記録**である ──
 *   `precache.json` は #532 段 B で足したので、**それより前に切った v3.2.0 の zip には
 *   在りえない**。無条件で要求したせいで、無傷の release に対して `pages.yml` が
 *   赤になり、**`/dev/` の更新が 2 回止まった**(run 500 / 501)。
 * 🔑 `pages.yml` 自身のコメントが「定数を動かすときはここを思い出すこと」と
 *   警告していたが、**定数ではなく門を足した**ので当たらなかった ── だから
 *   「過去の zip を検品する経路には、新しい要求を無条件で足さない」を機械で留める。
 * ⚠ 見るのは**実行する行**(コメントに満たされない)。
 */
describe('過去の zip を、新しい要求で落とさない(旗の名前に依らない)', () => {
  /**
   * 🔴 **この節は 2026-09-15 に「旗の名前に依らない」形へ書き直した**(#682)。
   *
   * ⚠ 直す前は `--require-precache-list` という**綴りで**書いてあった ── つまり
   *   **次に足した旗には 1 件も当たらない**。実際 `--require-duckdb` を足したとき、
   *   この節は 44 件すべて緑のまま通った(= 何も守っていなかった)。
   * 🔑 CLAUDE.md「戒めは**対象**ではなく**目的**で書く」の test 版である ──
   *   守りたいのは「precache.json」ではなく「**過去の成果物に効く要求を増やさない**」。
   */
  const distLines = (file: string, mode: 'product' | 'dev'): string[] =>
    readFileSync(join(DIR, file), 'utf-8')
      .split('\n')
      .filter((l) => !l.trim().startsWith('#') && l.includes(`check-dist.mjs ${mode}`));

  /** その行が渡している `--require-*` を全部拾う。 */
  const flagsOf = (line: string): string[] => line.match(/--require-[a-z-]+/g) ?? [];

  /** 焼きたての一式を見る経路 ── ここは要求する(要求しないと、欠けた版を配れる)。 */
  const FRESH = [
    { file: 'release.yml', mode: 'product' },
    { file: 'nightly.yml', mode: 'product' },
    { file: 'ci.yml', mode: 'dev' },
    { file: 'pages.yml', mode: 'dev' },
  ] as const;

  /**
   * 🔴 **焼きたてのどの経路にも要る旗。** ⚠ 1 本でも忘れると、そこだけ検品が緩む
   *   (「覆いを狭めない」)。⚠ `--require-manual` は product だけなのでここには入れない。
   */
  // 🔑 `--require-pdf`(#275 段①)を足した ── PDF を PKC の画面で読む窓の一式は設定で選んだ人だけが取りに行く物で、
  //    emit が止まった版をそのまま配ると、入にした人の窓が開かない
  const EVERY_FRESH = ['--require-precache-list', '--require-duckdb', '--require-pdf'];

  for (const c of FRESH) {
    it(`${c.file}(${c.mode}): 焼きたての検品に、要る旗が全部付いている`, () => {
      const lines = distLines(c.file, c.mode);
      expect(lines, `${c.file} に ${c.mode} の検品が無い(空振り)`).toHaveLength(1);
      const got = flagsOf(lines[0] as string);
      for (const want of EVERY_FRESH) {
        expect(got, `${want} が無い(plugin が emit を止めた版をそのまま配れる)`).toContain(want);
      }
    });
  }

  it('🔴 pages.yml: 過去の zip の検品には、要求の旗が 1 つも付いていない', () => {
    const lines = distLines('pages.yml', 'product');
    expect(lines, 'pages.yml に product の検品が無い(空振り)').toHaveLength(1);
    // ⚠ **名前で見ない** ── 「`--require-` で始まる物が 0 件」で見る。
    //    これが `/dev/` の配信を守っている唯一の行である(2026-09-09 に 2 回止めた)。
    expect(flagsOf(lines[0] as string), '過去の release を新しい要求で落としている').toEqual([]);
  });

  it('🔴 workflow が渡す旗は、全部 check-dist.mjs の受け口に在る', () => {
    const cli = readFileSync('scripts/check-dist.mjs', 'utf-8');
    const used = new Set(FRESH.flatMap((c) => flagsOf(distLines(c.file, c.mode)[0] as string)));
    // ⚠ 空振り防止 ── 実際に旗を拾えていること
    expect(used.size).toBeGreaterThanOrEqual(EVERY_FRESH.length);
    for (const f of used) {
      expect(cli, `受け口に無い綴りを workflow が渡している: ${f}`).toContain(`'${f}'`);
    }
  });
});

/**
 * 🔴 **dependabot の auto-merge は、CI を待ってから merge し、`/dev/` を配り直す**(#1039)。
 *
 * ⚠ 直す前は `gh pr merge --auto` の 1 行で、穴が 2 つあった:
 *   ① main に必須の検査が無いので **その場で merge** していた(`verify` の 4 分前)。
 *   ② `GITHUB_TOKEN` の push は workflow を起こさないので **`pages.yml` が走らず**、
 *      main より 1 commit 古い `/dev/` を配っていた(2026-09-24 に実測)。
 * 🔑 字面の pin だけでは「待つ loop が 1 度も回らない」「自分を待って止まる」を
 *   検出できない(§2)── だから **`run:` を `bash -e` で実際に走らせ**、`gh` を
 *   差し替えて 4 通りの終わり方を見る(#849 と同じ作法)。
 */
describe('#1039 ── dependabot の auto-merge は CI を待ち、/dev/ を配り直す', () => {
  const YML = join(DIR, 'dependabot-auto-merge.yml');
  const raw = readFileSync(YML, 'utf-8');
  const code = raw
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');

  /** `id: merge` の step の `run: |` の中身(10 字下げの続き)。 */
  function mergeRun(): string {
    const lines = code.split('\n');
    const at = lines.findIndex((l) => /^ {8}run: \|/.test(l));
    expect(at, 'run: | が無い(空振り)').toBeGreaterThan(-1);
    const body: string[] = [];
    for (const l of lines.slice(at + 1)) {
      if (l.trim() === '') continue;
      if (!/^ {10}/.test(l)) break;
      body.push(l.slice(10));
    }
    expect(body.length, 'run の中身が読めていない').toBeGreaterThan(5);
    return body.join('\n');
  }

  it('🔴 --auto を使っていない(その場で merge する穴)', () => {
    expect(code).not.toContain('--auto');
  });

  it('🔴 ③ の `gh workflow run` に要る actions: write を持つ', () => {
    expect(code).toMatch(/^permissions:\n(?: {2}.*\n)*? {2}actions: write$/m);
  });

  it('🔴 自分(check run 名 = job 名)を待っていない', () => {
    expect(code, 'job 名が auto-merge でない(自分を除く名前が外れる)').toMatch(/^ {2}auto-merge:$/m);
    expect(mergeRun()).toContain('select(.name != "auto-merge")');
  });

  it('🔴 順番: 待つ → merge → pages.yml を起こす', () => {
    const run = mergeRun();
    const wait = run.indexOf('check-runs');
    const merge = run.indexOf('gh pr merge --squash');
    const deploy = run.indexOf('gh workflow run pages.yml');
    expect(wait, '検査を読んでいない').toBeGreaterThanOrEqual(0);
    expect(merge, 'merge していない').toBeGreaterThan(wait);
    expect(deploy, '/dev/ を配り直していない').toBeGreaterThan(merge);
  });

  /**
   * 🔴 **④ merge の後の main に全量の CI を起こす**(2026-12-13、改善ループ第 1 周)。
   * ⚠ ②と同じ仕様(`GITHUB_TOKEN` の push は workflow を起こさない)で `ci.yml` の `on: push` も
   *   発火しない ── #2191 の squash(4e02358)には main の CI の run が 1 つも無かった(Actions の一覧で実測)。
   * 🔑 PR の CI は差分の範囲しか回さない日がある(lock だけなら全量へ倒れるが、merge 先の main が
   *   進んでいれば squash の結果そのものは誰も検めていない)。だから main の push と同じ全量を起こす。
   */
  it('🔴 ④ merge の後に ci.yml を起こし、ci.yml はその起動を受けて全量を回す', () => {
    const run = mergeRun();
    const merge = run.indexOf('gh pr merge --squash');
    const ci = run.indexOf('gh workflow run ci.yml');
    expect(ci, 'main の CI を起こしていない').toBeGreaterThan(merge);
    expect(run).toMatch(/gh workflow run ci\.yml --ref main --repo "\$REPO"/);
    const ciYml = readFileSync(join(DIR, 'ci.yml'), 'utf-8')
      .split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n');
    const head = ciYml.slice(ciYml.indexOf('\non:'), ciYml.indexOf('\njobs:'));
    expect(head, 'ci.yml が workflow_dispatch を受けない(起こしても 422 で落ちる)').toMatch(/^ {2}workflow_dispatch:/m);
    // ⚠ 起動しても PR 用の選んだ範囲だけでは意味が無い ── push 以外は全量へ倒れる条件であること
    expect(ciYml).toContain("if: github.event_name != 'pull_request'");
    expect(ciYml).toMatch(/run: npm test -- --shard=/);
    // ⚠ main の起動を後続に畳まれない(畳むのは PR のときだけ)
    expect(ciYml).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
  });

  it('🔴 ③ の `gh workflow run` は `--repo "$REPO"` を付ける(checkout の無い job では git から repo を読めない / #1039)', () => {
    // 2026-10-07 run 37586132034: merge は済んだのに `gh workflow run pages.yml --ref main` が
    // 「failed to run git: fatal: not a git repository」で落ち、`/dev/` が配られなかった
    expect(mergeRun()).toMatch(/gh workflow run pages\.yml --ref main --repo "\$REPO"/);
  });

  /**
   * 🔴 **本物の道具で走らせる。** `gh` を差し替え、`api` には fixture を返させ、
   * `pr merge` / `workflow run` は log に書かせる。⚠ 4 通り揃えるのが肝 ──
   * 緑だけ見ると「何をしても merge する」実装と区別が付かない。
   */
  type Case = { name: string; checks: string[]; exit: number; calls: string[] };
  const green = JSON.stringify([
    { name: 'verify', status: 'completed', conclusion: 'success' },
    { name: 'audit', status: 'completed', conclusion: 'skipped' },
  ]);
  const red = JSON.stringify([
    { name: 'verify', status: 'completed', conclusion: 'failure' },
    { name: 'audit', status: 'completed', conclusion: 'success' },
  ]);
  const pending = JSON.stringify([{ name: 'verify', status: 'in_progress', conclusion: null }]);
  const cases: Case[] = [
    { name: '緑なら merge → pages.yml → ci.yml', checks: [green], exit: 0, calls: ['pr merge --squash', 'workflow run pages.yml --ref main --repo o/r', 'workflow run ci.yml --ref main --repo o/r'] },
    { name: '赤なら merge しない', checks: [red], exit: 1, calls: [] },
    { name: '検査 0 件のまま上限 → merge しない', checks: ['[]'], exit: 1, calls: [] },
    { name: '走行中 → 緑(待ってから merge)', checks: [pending, pending, green], exit: 0, calls: ['pr merge --squash', 'workflow run pages.yml --ref main --repo o/r', 'workflow run ci.yml --ref main --repo o/r'] },
  ];
  for (const c of cases) {
    it(`🔴 bash -e で実際に走らせる: ${c.name}`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'pkc3-dependabot-'));
      try {
        // fixture は呼ばれるたびに次へ進む(最後の物で止まる)
        c.checks.forEach((j, i) => writeFileSync(join(dir, `checks.${i}.json`), j));
        writeFileSync(join(dir, 'calls.log'), '');
        writeFileSync(
          join(dir, 'gh'),
          [
            '#!/bin/sh',
            'case "$1" in',
            '  api)',
            '    i=$(cat "$PKC3_FAKE_DIR/i" 2>/dev/null || echo 0)',
            '    f="$PKC3_FAKE_DIR/checks.$i.json"',
            '    [ -f "$f" ] || f="$PKC3_FAKE_DIR/checks.$((i-1)).json"',
            '    echo $((i+1)) > "$PKC3_FAKE_DIR/i"',
            '    cat "$f";;',
            // 🔴 本物の `gh workflow run` の意味論を真似る(#1039、2026-10-07): checkout の無い job では
            //    `--repo` が無いと git から repo を読もうとして落ちる。stub を本物より甘くしない
            '  workflow)',
            '    case " $* " in *" --repo "*) echo "$*" >> "$PKC3_FAKE_DIR/calls.log";;',
            '      *) echo "failed to run git: fatal: not a git repository (or any of the parent directories): .git" >&2; exit 1;;',
            '    esac;;',
            '  *) echo "$*" >> "$PKC3_FAKE_DIR/calls.log";;',
            'esac',
          ].join('\n') + '\n',
          { mode: 0o755 },
        );
        const r = spawnSync('bash', ['-e', '-c', mergeRun()], {
          env: {
            ...process.env,
            PATH: `${dir}:${process.env['PATH'] ?? ''}`,
            PKC3_FAKE_DIR: dir,
            PR_URL: 'https://example.invalid/pr/1',
            HEAD_SHA: 'deadbeef',
            REPO: 'o/r',
            PKC3_WAIT_SECONDS: '2',
            PKC3_POLL_SECONDS: '0',
          },
          encoding: 'utf-8',
          stdio: 'pipe',
          timeout: 20_000,
        });
        expect(r.status, `exit が違う\nstdout: ${r.stdout}\nstderr: ${r.stderr}`).toBe(c.exit);
        const calls = readFileSync(join(dir, 'calls.log'), 'utf-8')
          .split('\n')
          .filter(Boolean)
          .map((l) => l.replace(/ https?:\S+/, ''));
        expect(calls).toEqual(c.calls);
        // 🔴 「走行中 → 緑」は、**緑の fixture まで読んでから** merge したことを見る ──
        //    呼んだ回数を見ないと、走行中のまま merge する実装(pending を数えない)も
        //    同じ calls / exit になる(変異 M5 が SURVIVED で教えた)
        const apiCalls = Number(readFileSync(join(dir, 'i'), 'utf-8').trim());
        expect(apiCalls, '最後の fixture まで読む前に終わっている').toBeGreaterThanOrEqual(c.checks.length);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

/**
 * 🔴 **夜の門: `/dev/` が main の HEAD を配っているか**(#1039)。
 * 直しただけでは、次に引き金が外れた日にまた静かに止まる ── 「main の HEAD に
 * Deploy Pages の run が在るか」を夜に引き、無ければ赤(台帳の issue へ出る)。
 */
describe('#1039 ── 夜に「/dev/ が main の HEAD を配ったか」を見る', () => {
  const YML = join(DIR, 'nightly.yml');
  const code = readFileSync(YML, 'utf-8')
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');

  function stepRun(): string {
    const lines = code.split('\n');
    const at = lines.findIndex((l) => l.trim() === 'id: pages_deployed_check');
    expect(at, 'pages_deployed_check の step が無い').toBeGreaterThan(-1);
    const runAt = lines.findIndex((l, i) => i > at && /^ {8}run: \|/.test(l));
    expect(runAt, 'run: | が無い').toBeGreaterThan(at);
    const body: string[] = [];
    for (const l of lines.slice(runAt + 1)) {
      if (l.trim() === '') continue;
      if (!/^ {10}/.test(l)) break;
      body.push(l.slice(10));
    }
    expect(body.length).toBeGreaterThan(2);
    return body.join('\n');
  }

  it('🔴 step が在り、前が落ちても走り、pages.yml の run を引く', () => {
    const lines = code.split('\n');
    const at = lines.findIndex((l) => l.trim() === 'id: pages_deployed_check');
    expect(at).toBeGreaterThan(-1);
    const block = lines.slice(at, at + 4).join('\n');
    expect(block, '前が落ちると走らない(#221 の教訓)').toContain('!cancelled()');
    expect(stepRun()).toContain('--workflow pages.yml');
    expect(code, 'gh run list に要る actions: read が無い').toMatch(/^permissions:\n(?: {2}.*\n)*? {2}actions: read$/m);
  });

  for (const c of [
    { name: 'run が無ければ赤', found: '0', exit: 1 },
    { name: 'run が在れば緑', found: '1', exit: 0 },
  ]) {
    it(`🔴 bash -e で実際に走らせる: ${c.name}`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'pkc3-pages-check-'));
      try {
        writeFileSync(join(dir, 'gh'), `#!/bin/sh\necho ${c.found}\n`, { mode: 0o755 });
        const r = spawnSync('bash', ['-e', '-c', stepRun()], {
          env: { ...process.env, PATH: `${dir}:${process.env['PATH'] ?? ''}`, REPO: 'o/r', SHA: 'deadbeef' },
          encoding: 'utf-8',
          stdio: 'pipe',
          timeout: 20_000,
        });
        expect(r.status, `stdout: ${r.stdout}\nstderr: ${r.stderr}`).toBe(c.exit);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

/**
 * 🔴 **夜の門: main の HEAD に全量の CI が走ったか**(自律改善ループ第 2 周)。
 * PR の CI は差分に絞る(`test-pr.mjs`)ので、全量は main の CI だけが回す。
 * GITHUB_TOKEN の merge は push の CI を起こさない ── 引き金が外れた日に夜が鳴るようにする。
 */
describe('夜に「main の HEAD に全量の CI が走ったか」を見る', () => {
  const YML = join(DIR, 'nightly.yml');
  const code = readFileSync(YML, 'utf-8')
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');

  function stepRun(): string {
    const lines = code.split('\n');
    const at = lines.findIndex((l) => l.trim() === 'id: main_ci_check');
    expect(at, 'main_ci_check の step が無い').toBeGreaterThan(-1);
    const runAt = lines.findIndex((l, i) => i > at && /^ {8}run: \|/.test(l));
    expect(runAt, 'run: | が無い').toBeGreaterThan(at);
    const body: string[] = [];
    for (const l of lines.slice(runAt + 1)) {
      if (l.trim() === '') continue;
      if (!/^ {10}/.test(l)) break;
      body.push(l.slice(10));
    }
    expect(body.length).toBeGreaterThan(2);
    return body.join('\n');
  }

  it('🔴 step が在り、前が落ちても走り、ci.yml の main の run を sha で引く', () => {
    const lines = code.split('\n');
    const at = lines.findIndex((l) => l.trim() === 'id: main_ci_check');
    expect(at).toBeGreaterThan(-1);
    const block = lines.slice(at, at + 4).join('\n');
    expect(block, '前が落ちると走らない(#221 の教訓)').toContain('!cancelled()');
    const run = stepRun();
    expect(run).toContain('--workflow ci.yml');
    expect(run).toContain('--branch main');
    expect(run).toContain('.headSha == \\"$SHA\\"');
    expect(code, 'gh run list に要る actions: read が無い').toMatch(/^permissions:\n(?: {2}.*\n)*? {2}actions: read$/m);
  });

  for (const c of [
    { name: 'run が無ければ赤', found: '0', exit: 1 },
    { name: 'run が在れば緑', found: '2', exit: 0 },
  ]) {
    it(`🔴 bash -e で実際に走らせる: ${c.name}`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'pkc3-main-ci-check-'));
      try {
        // 偽の gh は渡された引数を残す ── 正しい workflow を引いたかも確かめる
        writeFileSync(join(dir, 'gh'), `#!/bin/sh\necho "$@" > "${dir}/args"\necho ${c.found}\n`, { mode: 0o755 });
        const r = spawnSync('bash', ['-e', '-c', stepRun()], {
          env: { ...process.env, PATH: `${dir}:${process.env['PATH'] ?? ''}`, REPO: 'o/r', SHA: 'deadbeef' },
          encoding: 'utf-8',
          stdio: 'pipe',
          timeout: 20_000,
        });
        expect(r.status, `stdout: ${r.stdout}\nstderr: ${r.stderr}`).toBe(c.exit);
        const args = readFileSync(join(dir, 'args'), 'utf-8');
        expect(args).toContain('run list --repo o/r --workflow ci.yml --branch main');
        expect(args).toContain('deadbeef');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

describe('#400 段④ ── 雛形を置く順番', () => {
  const cases = [
    { file: 'pages.yml', check: 'check-dist.mjs dev' },
    { file: 'release.yml', check: 'check-dist.mjs product' },
  ] as const;

  for (const c of cases) {
    it(`${c.file}: 検品の後に雛形を焼いて置く`, () => {
      const text = readFileSync(join(DIR, c.file), 'utf-8');
      const at = text.indexOf(c.check);
      const build = text.indexOf('npm run build:portable');
      const copy = text.indexOf('dist-portable/pkc3.html');
      // 空振り防止 ── 3 つとも実在する(消えたら 0 件ではなく -1 で落ちる)
      expect(at, `${c.check} が無い`).toBeGreaterThanOrEqual(0);
      expect(build, '雛形を焼く step が無い').toBeGreaterThanOrEqual(0);
      expect(copy, '雛形を置く行が無い').toBeGreaterThanOrEqual(0);
      expect(build, '🔴 検品の前に雛形を焼いている').toBeGreaterThan(at);
      expect(copy, '焼く前に置こうとしている').toBeGreaterThan(build);
    });
  }

  /**
   * 🔴 **夜は雛形を焼いて、同じ検品に通す**(#1157)。
   *
   * ⚠ 雛形の cap(`PORTABLE_CAP_KB`)が鳴る場所は、release の zip を展開する
   *   `pages.yml` の product 側**しか無かった** ── 通常増加で cap に触れたことに
   *   気づくのが本番配布の日で、`/dev/` の更新まで巻き添えで止まった
   *   (v3.2.0 run 33256868235 / v3.3.0 run 36519233180)。
   * 🔑 上の 2 経路と**向きが逆**である ── 夜は「検品の**前**」に焼く(夜の dist は
   *   誰も展開しないので、検品の後に置く理由が無く、前に置かないと検品が見ない)。
   *   ただし `npm run build` より**後**(前に焼くと precache 一覧に載り、
   *   検品が「precache に雛形が載っている」で落とす)。
   * ⚠ **見るのは実行する行** ── 注釈に `build:portable` も書いてあるので、
   *   コメントごと数えると step を消しても緑になる(§1 の 5 度目)。
   */
  it('🔴 nightly.yml: 本体の build の後・検品の前に雛形を焼いて置く(#1157)', () => {
    const code = readFileSync(join(DIR, 'nightly.yml'), 'utf-8')
      .split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n');
    const build = code.search(/VITE_PKC_KIND=product npm run build$/m);
    const portable = code.indexOf('VITE_PKC_KIND=product npm run build:portable');
    const copy = code.indexOf('cp dist-portable/pkc3.html dist/portable-template.html');
    const check = code.indexOf('check-dist.mjs product');
    // 空振り防止 ── 4 つとも実在する(消えたら -1 で落ちる)
    expect(build, 'product の build が無い').toBeGreaterThanOrEqual(0);
    expect(portable, '🔴 夜に雛形を焼く step が無い(cap が鳴るのが配る日に戻る)').toBeGreaterThanOrEqual(0);
    expect(copy, '雛形を dist へ置く行が無い(焼いても検品が見ない)').toBeGreaterThanOrEqual(0);
    expect(check, 'product の検品が無い').toBeGreaterThanOrEqual(0);
    expect(portable, '🔴 本体の build より前に焼いている(precache に載る)').toBeGreaterThan(build);
    expect(copy, '焼く前に置こうとしている').toBeGreaterThan(portable);
    expect(check, '🔴 検品の後に置いている(夜の検品が雛形を 1 度も見ない)').toBeGreaterThan(copy);
    // ⚠ product の検品が 1 本であること ── 2 本に割ると #648 💭 の節(`toHaveLength(1)`)が
    //    落ちるので、雛形の検品は**同じ 1 行**で済ませる(別 step を足さない)
    expect(code.split('check-dist.mjs product').length - 1).toBe(1);
  });

  /** pages.yml を「jobs: より前」と job ごとの本文(コメント行を剥がしたもの)に切り分ける */
  function pagesJobs(): { top: string; build: string; deploy: string } & Record<string, string> {
    const code = readFileSync(join(DIR, 'pages.yml'), 'utf-8')
      .split('\n')
      .filter((l) => !/^\s*#/.test(l));
    const at = code.indexOf('jobs:');
    const out: Record<string, string> = {};
    let name = '';
    for (const l of code.slice(at + 1)) {
      const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
      if (m) {
        name = m[1] ?? '';
        out[name] = '';
        continue;
      }
      if (name) out[name] += l + '\n';
    }
    const jobs = { ...out } as { top: string; build: string; deploy: string } & Record<string, string>;
    Object.defineProperty(jobs, 'top', { value: code.slice(0, at).join('\n') + '\n', enumerable: false });
    return jobs;
  }

  /**
   * 🔴 **雛形が焼けなくても、アプリ本体の配信は止めない**(#1014)。
   *
   * ⚠ 2026-09-18 にここで踏んだ:`build/portable/fold.mjs` が上流(vite 8.3.0 が
   *   内包する Rolldown)のコード生成の変化に当たらなくなり、雛形の step が落ちた
   *   ── その結果 `configure-pages` / `upload-pages-artifact` / **`deploy-pages`** が
   *   **3 つとも skip** され、**`/dev/` が 2 日間更新されなかった**(Build dev は緑)。
   *
   * 🔑 雛形は**アプリの一部ではない**(押したときだけ取りに行く別の成果物)。
   *   無ければアプリが画面で「雛形を取れませんでした」と言うので、**無言で壊れない**。
   * ⚠ だが**黙って配るのも不可**である ── 配ったうえで **job は赤**にする。
   *   赤が消えると「雛形がいつの間にか焼けていない」を誰も知らない
   *   (CLAUDE.md「赤が届く先を作る」── Nightly が 13 晩赤かった件と同じ型)。
   *
   * ⚠ **見るのは実行する行**である ── 注釈には `continue-on-error` も `#1014` も
   *   書いてあるので、コメントごと数えると**外しても緑**になる(§1 の 5 度目)。
   */
  it('🔴 pages.yml: 雛形が落ちても配り、そのうえで job を赤にする(#1014)', () => {
    const raw = readFileSync(join(DIR, 'pages.yml'), 'utf-8');
    const code = raw
      .split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n');

    // ① 雛形の step が、名前(id)を持ち、落ちても止まらない
    const portable = code.indexOf('npm run build:portable');
    expect(portable, '雛形を焼く行が無い(空振り)').toBeGreaterThanOrEqual(0);
    const head = code.slice(0, portable);
    const stepStart = head.lastIndexOf('- name:');
    expect(stepStart, '雛形の step の頭が読めない').toBeGreaterThanOrEqual(0);
    const block = code.slice(stepStart, portable);
    expect(block, '🔴 雛形の step に id: portable が無い').toContain('id: portable');
    expect(block, '🔴 雛形が落ちると、以降の配る step が全部 skip される').toContain(
      'continue-on-error: true',
    );

    // ② 雛形の結果を build job の outputs で deploy job へ渡している
    //    (step の結果は job をまたいで見えない ── `steps.portable` のままだと常に空で、赤が出ない)
    const jobs = pagesJobs();
    expect(jobs.build, 'build job が無い(空振り)').toBeTruthy();
    expect(jobs.deploy, 'deploy job が無い(空振り)').toBeTruthy();
    // ⚠ `outputs:` の直下に在ること ── `env:` 等へ移ると needs.build.outputs.* は空で、ガードが永久に鳴らない
    expect(jobs.build, '🔴 build job が雛形の結果を outputs で渡していない').toMatch(
      /^ {4}outputs:\n(?: {6}.*\n)*? {6}portable_outcome: \$\{\{ steps\.portable\.outcome \}\}$/m,
    );

    // ③ 落ちたことを赤で残す step が deploy job に在る
    const guard = jobs.deploy.indexOf("if: needs.build.outputs.portable_outcome == 'failure'");
    expect(guard, '🔴 雛形の失敗を赤で残す step が無い(緑のまま配ってしまう)').toBeGreaterThanOrEqual(
      0,
    );
    expect(jobs.deploy.slice(guard), '赤で残す step が exit 1 で終わっていない').toContain('exit 1');
    expect(code, '🔴 build job の step の結果を deploy job から直に読んでいる(常に空)').not.toContain(
      "if: steps.portable.outcome == 'failure'",
    );

    // ④ 🔴 その step は deploy の「後」── 前に置くと、また配信ごと止まる
    const deploy = jobs.deploy.indexOf('actions/deploy-pages@');
    expect(deploy, 'deploy-pages が無い(空振り)').toBeGreaterThanOrEqual(0);
    expect(guard, '🔴 赤で残す step が deploy より前に在る(配信ごと止まる)').toBeGreaterThan(deploy);
  });

  /**
   * 🔴 **build と deploy は別 job**(GitHub Pages 公式の構成)。
   *
   * ⚠ 1 job だと、Pages 側の一時障害(`Deployment failed, try again later.`)で落ちた
   *   run を Re-run すると `upload-pages-artifact` がもう一度走り、同じ名前の artifact が
   *   2 つになって **`Multiple artifacts` で二度と通らない**。
   * ⚠ `cancel-in-progress: true` は deploy の最中の run を後の run が切る ── 公式の推奨は `false`。
   */
  it('🔴 pages.yml: upload-pages-artifact と deploy-pages は別 job / deploy は build を待つ', () => {
    const jobs = pagesJobs();
    expect(Object.keys(jobs).sort(), 'job は build と deploy の 2 つ').toEqual(['build', 'deploy']);
    expect(jobs.build, 'build に upload が無い').toContain('actions/upload-pages-artifact@');
    expect(jobs.build, '🔴 build で deploy している(Re-run で Multiple artifacts)').not.toContain(
      'actions/deploy-pages@',
    );
    expect(jobs.deploy, 'deploy に deploy-pages が無い').toContain('actions/deploy-pages@');
    expect(jobs.deploy, '🔴 deploy で upload している(Re-run で Multiple artifacts)').not.toContain(
      'actions/upload-pages-artifact@',
    );
    expect(jobs.deploy, '🔴 deploy が build を待たない').toMatch(/^\s+needs: build$/m);
    expect(jobs.deploy, 'deploy に github-pages 環境が無い').toMatch(/name: github-pages/);
    expect(jobs.deploy, 'deploy に pages: write が無い').toMatch(/^\s+pages: write$/m);
    expect(jobs.deploy, 'deploy に id-token: write が無い').toMatch(/^\s+id-token: write$/m);
    // 🔴 deploy は build が落ちたら走らない ── job に `if:`(`always()` 等)を付けると失敗した build の後でも配る
    expect(jobs.deploy, '🔴 deploy job に if: がある(build の失敗を素通りしうる)').not.toMatch(/^ {4}if:/m);
    // 🔴 書き込み権は deploy job だけ ── build(npm ci で外部のコードを走らせる側)は完全一致で固定する
    //    (`write-all` や flow 形式 `{ pages: write }` も、`pages: read` の削除も落とす)
    const perm = /^ {4}permissions:(.*)\n((?: {6}.*\n)*)/m.exec(jobs.build);
    expect(perm, 'build job に permissions が無い(workflow 全体の既定を継ぐ)').toBeTruthy();
    expect((perm![1] ?? '').trim(), '🔴 build の permissions がブロック形式でない').toBe('');
    expect((perm![2] ?? '').trim().split('\n').map((l) => l.trim()).sort()).toEqual(['contents: read', 'pages: read']);
    expect(jobs.top, '🔴 workflow 全体に pages / id-token の書込権がある').not.toMatch(
      /^\s+(pages|id-token): write$/m,
    );
  });

  it('🔴 pages.yml: 進行中の deploy を途中で切らない(cancel-in-progress: false)', () => {
    const { top } = pagesJobs();
    const m = top.match(/^concurrency:\n((?:[ ]+.*\n)+)/m);
    expect(m, 'concurrency が無い(空振り)').toBeTruthy();
    expect(m![1]).toMatch(/^\s+group: pages$/m);
    expect(m![1], '🔴 deploy の最中の run を後の run が切る').toMatch(/^\s+cancel-in-progress: false$/m);
  });

  it('🔴 置き先の名前は、アプリが取りに行く名前と同じ', () => {
    // ⚠ 名前が食い違うと、押しても **404 で「書き出せません」**になる ──
    //   しかも CI は緑のままなので、user の報告でしか分からない
    // 取りに行く名前は `fetchPortableTemplate`(export-portable.ts)へ移った(404 の字の判断をそこへ寄せたため)
    const app = readFileSync('src/adapter/ui/actions/export-portable.ts', 'utf-8');
    expect(app, 'アプリが雛形を取りに行っていない').toContain("'portable-template.html'");
    expect(readFileSync('src/main.ts', 'utf-8'), 'main が雛形の取得を通していない').toContain('fetchPortableTemplate(');
    for (const f of ['pages.yml', 'release.yml'])
      expect(readFileSync(join(DIR, f), 'utf-8'), `${f} が別の名前で置いている`).toContain(
        'portable-template.html',
      );
  });

  /**
   * 🔴 **step の名前が、YAML のコメントで切られていない**(2026-08-29 に踏んだ)。
   *
   * ⚠ YAML は**空白の後の `#`** から先を捨てる。だから
   *   `name: 検品(テンプレートが配られたか / #591)` は
   *   **「検品(テンプレートが配られたか /」で切れる** ── CI の画面には
   *   宙ぶらりんの名前だけが出て、**issue 番号が読み手に届かない**。
   * 🔑 この repo の作法は「**読み手に渡す識別子は、渡す前に実在と中身を確かめる**」で、
   *   番号が消える形はそこに当たる。
   *
   * ⚠ **YAML の parser を足さない**(この repo に dep は無い)── 規則そのものを見る:
   *   **引用符で囲っていない値**の中に ` #` が在れば、そこから先は落ちる。
   *   🔑 直し方は 1 つ、**値を引用符で囲む**こと。
   */
  it('🔴 step の名前が YAML のコメントで切れていない', () => {
    const bad: string[] = [];
    let seen = 0;
    for (const file of readdirSync(DIR).filter((f) => f.endsWith('.yml'))) {
      for (const line of readFileSync(join(DIR, file), 'utf-8').split('\n')) {
        const m = /^\s*(?:- )?name:\s*(.*)$/.exec(line);
        if (m === null) continue;
        const v = (m[1] ?? '').trim();
        if (v === '') continue;
        seen += 1;
        // ⚠ 引用符で囲ってあれば `#` は落ちない ── 対象外
        if (/^['"]/.test(v)) continue;
        if (/\s#/.test(v)) bad.push(`${file}: ${line.trim()}`);
      }
    }
    // ⚠ 空振り防止 ── name の行を本当に読めている
    expect(seen, 'name の行が 1 つも読めていない(台の空振り)').toBeGreaterThan(10);
    expect(
      bad,
      'YAML のコメントで名前が切れる ── 値を引用符で囲む(#591 の step で実際に踏んだ)',
    ).toEqual([]);
  });
});

/**
 * 🔴 **焼いた一式が「どの枝を頼んだか」を自分で言えること**(2026-09-14、#431 の後始末)。
 *
 * ⚠ 成果物に在ったのは `lo_sha` だけだった ── だから「その SHA は 26.8 の枝の物か」を
 *   後から言うには、**上流を clone して `git merge-base --is-ancestor` を打つ**しかなかった
 *   (#431 で実際にやった)。🔑 焼いた側は知っているのだから、**その場で書き残す**。
 *
 * ⚠ ここで見るのは**実行する行だけ**である(CLAUDE.md §1 の 5 度目・10 度目)──
 *   この file の注記にも上の workflow の注記にも `master` / `libreoffice-26-8` の字が在るので、
 *   yml 全体を `toContain` で見ると**自分の解説に満たされる**。
 */
describe('office-wasm ── 焼いた一式に「頼んだ枝」を残す', () => {
  const YML = join(DIR, 'office-wasm-build.yml');

  /** `printf '%s\n' "{ … }" > build-info.json` の**中身だけ**を抜き出す。 */
  function buildInfoBlock(): string {
    const yml = readFileSync(YML, 'utf-8');
    const m = /printf '%s\\n' "\{([\s\S]*?)\}" > build-info\.json/.exec(yml);
    // ⚠ 空振り防止 ── 抜き出せていなければ、下の検査は何も見ていない
    expect(m, 'build-info.json を組む行を引けない(形が変わった?)').not.toBeNull();
    return m![1]!;
  }

  it('🔴 build-info.json が、頼んだ枝の名前を持つ', () => {
    const block = buildInfoBlock();
    // ⚠ 空振り防止 ── 既に在る field が引けることを先に見る
    expect(block, 'lo_sha が引けない(抜き出しが外れている)').toContain('\\"lo_sha\\"');
    expect(block, '頼んだ枝を残していない').toContain('\\"lo_ref\\"');
  });

  it('🔴 その値は、実際に clone した ref から来る(入力を読み直さない)', () => {
    const block = buildInfoBlock();
    const m = /\\"lo_ref\\": \\"([^\\]+)\\"/.exec(block);
    expect(m, 'lo_ref の値を引けない').not.toBeNull();
    // 🔑 `${lo_ref}` = clone の step が `$GITHUB_ENV` へ書いた**解決済みの ref**。
    // ⚠ ここで `${{ github.event.inputs.lo_ref }}` を読み直すと、**渡されなかった回**に
    //    clone は既定の枝を建てたのに、記録は空になる(食い違いが静かに残る)。
    expect(m![1], '入力を読み直している(clone が使った ref と食い違いうる)').toBe('${lo_ref}');
  });

  /**
   * 🔴 **既定が 2 か所に在る**(CLAUDE.md §7)。入力の `default:` と、
   * 渡されなかったときの shell の落ち先 ── **2026-09-12 は前者しか直さなかった**ので、
   * 渡さずに焼くと `master`(未リリースの alpha)が建つ形が残っていた。
   */
  it('🔴 渡されなかったときの落ち先が、入力の既定と同じ', () => {
    const yml = readFileSync(YML, 'utf-8');
    const fallback = /^\s*ref="\$\{ref:-([^}]+)\}"/m.exec(yml);
    expect(fallback, '落ち先を引けない(clone の step の形が変わった?)').not.toBeNull();
    const declared = /lo_ref:[\s\S]{0,900}?default: '([^']+)'/.exec(yml);
    expect(declared, '入力の既定を引けない').not.toBeNull();
    expect(fallback![1], '落ち先と入力の既定が食い違っている').toBe(declared![1]);
    // ⚠ 対照群 ── 揃っていても、揃った先が alpha なら意味が無い
    expect(fallback![1], '落ち先が master(未リリースの alpha)').not.toBe('master');
  });
});

/**
 * 🔴 **`verify` は集約 job で、unit は 3 本に割って並列に回す**(2026-10-18、`ci-verify-speed`)。
 *
 * ⚠ 割ると「`verify` が赤を拾わない」「shard の付け忘れ(全量を 3 回回す / 1 本だけ回す)」が静かに起きうる。
 *   shard の割り方そのものは vitest 本体の機能(`vitest list` は --shard を無視するので数えられない)。
 *   3 shard の和 = 全量は、実際に 3 本回した passed / skipped 件数を全量と突き合わせて確かめた。
 */
describe('verify の割り方(unit shard + 集約)', () => {
  const CI_TEXT = readFileSync(join('.github', 'workflows', 'ci.yml'), 'utf8')
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
  const jobBody = (name: string): string => {
    const m = new RegExp(`\\n {2}${name}:\\n([\\s\\S]*?)(?=\\n {2}[A-Za-z0-9_-]+:\\n|$)`).exec(CI_TEXT);
    return m ? (m[1] as string) : '';
  };

  it('🔴 verify は static と unit を待ち、always() で赤を拾い、success 以外は落とす', () => {
    const v = jobBody('verify');
    expect(v, 'verify の本文が取れていない').toContain('needs: [static, unit]');
    expect(v, 'always() が無いと needs の失敗で verify が skipped になり赤に見えない').toContain(
      'always()',
    );
    expect(v).toContain('needs.static.result');
    expect(v).toContain('needs.unit.result');
    expect(v).toContain('!= "success"');
    expect(v, '集約 job は検査を回さない').not.toContain('npm ci');
  });

  it('🔴 unit は matrix 3 本で、PR も main push も --shard を渡す(全量の取りこぼしが無い)', () => {
    const u = jobBody('unit');
    expect(u, 'unit の本文が取れていない').toContain('shard: [1, 2, 3]');
    expect(u).toContain('fail-fast: false');
    // 行の数 = 実行する step の数(PR 用・main push 用の 2 本)── 両方に shard が付く
    const runs = u.split('\n').filter((l) => /^\s+run: (node scripts\/test-pr\.mjs|npm test)/.test(l));
    expect(runs, 'unit の実行行が 2 本ではない(空振り)').toHaveLength(2);
    for (const r of runs) expect(r, '--shard が付いていない').toContain('--shard=${{ matrix.shard }}/3');
  });

  it('🔴 static に型 / lint / build / dist 検品が揃っている(unit へ移して落としていない)', () => {
    const s = jobBody('static');
    for (const want of ['npm run typecheck', 'npm run lint', 'npm run build', 'check-dist.mjs dev']) {
      expect(s, `static に ${want} が無い`).toContain(want);
    }
    expect(s, 'unit は static に居ない').not.toContain('vitest');
  });
});
