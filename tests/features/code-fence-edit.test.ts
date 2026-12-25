/** @vitest-environment node */
/**
 * 🔴 **コード枠(```)の中身だけを差し替える純関数**(#1044 段3)。
 *
 * ⚠ 観測点は「開く」(`openCodeFenceAt`)と「探し直して差し替える」
 *   (`replaceCodeFenceContent` / `locateCodeFence`)── どちらも DOM も state も
 *   知らない純関数なので、原文だけで全数を当てる。
 */
import { describe, expect, it } from 'vitest';
import {
  openCodeFenceAt,
  replaceCodeFenceContent,
  locateCodeFence,
} from '../../src/features/markdown/code-fence-edit';

describe('openCodeFenceAt(#1044 段3)', () => {
  it('🔴 開きの行から、中身だけを控える(開き・閉じの行は含まない)', () => {
    const body = ['# note', '', '```js', 'const a = 1;', 'const b = 2;', '```', '', '続き'].join(
      '\n',
    );
    const got = openCodeFenceAt(body, 2);
    expect(got, '開けなかった').not.toBeNull();
    expect(got!.line).toBe(2);
    expect(got!.openLine).toBe('```js');
    expect(got!.original).toBe('const a = 1;\nconst b = 2;');
    expect(got!.quote).toBe(0);
  });

  it('🔴 開きの行以外を押すと開かない(枠の中の任意の行では特定しない)', () => {
    const body = ['```js', 'const a = 1;', '```'].join('\n');
    expect(openCodeFenceAt(body, 1)).toBeNull();
    expect(openCodeFenceAt(body, 2)).toBeNull();
  });

  it('🔴 閉じていない枠(末尾まで続く)は開かない', () => {
    const body = ['```js', 'const a = 1;'].join('\n');
    expect(openCodeFenceAt(body, 0)).toBeNull();
  });

  it('🔴 その行が枠でなければ開かない', () => {
    const body = ['ただの段落です。'].join('\n');
    expect(openCodeFenceAt(body, 0)).toBeNull();
  });

  it('🔴 空の枠(開き・閉じが隣り合う)は原文が空文字', () => {
    const body = ['```js', '```'].join('\n');
    const got = openCodeFenceAt(body, 0);
    expect(got!.original).toBe('');
  });

  it('🔴 引用の中の枠は、前置きを剥がした中身を控える(#775 と同じ作法)', () => {
    const body = ['> ```js', '> const a = 1;', '> ```'].join('\n');
    const got = openCodeFenceAt(body, 0);
    expect(got, '引用の中の枠を開けなかった').not.toBeNull();
    expect(got!.openLine).toBe('```js');
    expect(got!.original).toBe('const a = 1;');
    expect(got!.quote).toBe(1);
  });

  it('🔴 `~~~` の柵でも開ける', () => {
    const body = ['~~~python', 'x = 1', '~~~'].join('\n');
    const got = openCodeFenceAt(body, 0);
    expect(got!.openLine).toBe('~~~python');
    expect(got!.original).toBe('x = 1');
  });

  it('🔴 負数・非整数の行は開かない(防波堤)', () => {
    const body = ['```js', 'x', '```'].join('\n');
    expect(openCodeFenceAt(body, -1)).toBeNull();
    expect(openCodeFenceAt(body, 1.5)).toBeNull();
  });
});

describe('replaceCodeFenceContent(#1044 段3、§9)', () => {
  const body = ['# note', '', '```js', 'const a = 1;', '```', '', '続き'].join('\n');

  it('🔴 行が同じなら、開いたときの身元と比べて差し替える', () => {
    const id = openCodeFenceAt(body, 2)!;
    const r = replaceCodeFenceContent(body, id, 'const a = 2;');
    expect(r.ok, '差し替えに失敗した').toBe(true);
    if (r.ok) {
      expect(r.body).toBe(['# note', '', '```js', 'const a = 2;', '```', '', '続き'].join('\n'));
    }
  });

  it('🔴 行がずれても、同じ柵・同じ中身の枠を探し直して差し替える', () => {
    const id = openCodeFenceAt(body, 2)!;
    // 別の窓が上に見出しを 1 つ足した(枠は 1 行下がる)
    const shifted = ['# note', '', '## もう1つの見出し', '', '```js', 'const a = 1;', '```', '', '続き'].join(
      '\n',
    );
    const r = replaceCodeFenceContent(shifted, id, 'const a = 2;');
    expect(r.ok, '探し直しに失敗した').toBe(true);
    if (r.ok) {
      expect(r.body).toBe(
        ['# note', '', '## もう1つの見出し', '', '```js', 'const a = 2;', '```', '', '続き'].join(
          '\n',
        ),
      );
    }
  });

  it('🔴 枠の中身が別の場所で書き換えられていたら、1 文字も書かずに断る(missing)', () => {
    const id = openCodeFenceAt(body, 2)!;
    const changed = ['# note', '', '```js', 'const a = 999;', '```', '', '続き'].join('\n');
    const r = replaceCodeFenceContent(changed, id, 'const a = 2;');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('missing');
  });

  it('🔴 同じ身元の枠が 2 個以上あれば、どれか決まらないので断る(ambiguous)', () => {
    const id = openCodeFenceAt(body, 2)!;
    // ⚠ 開いた行(2)には**もう枠が無い**形にする ── そうしないと「開いた行の枠」の
    //   直接一致が先に決まり、あいまいさを試せない(§9 の手順①が②より先に効く)。
    const twice = [
      '# note',
      '',
      '段落が増えて、開いた行はもう枠ではない',
      '',
      '```js',
      'const a = 1;',
      '```',
      '',
      '```js',
      'const a = 1;',
      '```',
    ].join('\n');
    const r = replaceCodeFenceContent(twice, id, 'const a = 2;');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('ambiguous');
  });

  it('🔴 引用の中の枠は、前置きを付け直して差し戻す(#775 と同じ)', () => {
    const quoted = ['> ```js', '> const a = 1;', '> ```'].join('\n');
    const id = openCodeFenceAt(quoted, 0)!;
    const r = replaceCodeFenceContent(quoted, id, 'const a = 2;\nconst b = 3;');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body).toBe(['> ```js', '> const a = 2;', '> const b = 3;', '> ```'].join('\n'));
    }
  });

  it('🔴 引用の外へ移った(引用の深さが違う)枠は、身元が一致しない', () => {
    const id = openCodeFenceAt(body, 2)!; // quote: 0
    const quotedElsewhere = ['> ```js', '> const a = 1;', '> ```'].join('\n');
    const r = replaceCodeFenceContent(quotedElsewhere, id, 'const a = 2;');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('missing');
  });
});

describe('locateCodeFence(#1044 段3。replaceCodeFenceContent と同じ探し方)', () => {
  it('🔴 差し替えずに、いまどこに在るかだけ答える', () => {
    const body = ['```js', 'const a = 1;', '```'].join('\n');
    const id = openCodeFenceAt(body, 0)!;
    const shifted = ['', '```js', 'const a = 1;', '```'].join('\n');
    const r = locateCodeFence(shifted, id);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.fence.start).toBe(1);
  });

  it('🔴 CRLF 改行のノートでも正しく開き、元の改行コードを保って差し替える(#1075)', () => {
    const crlfBody = ['# Windows で作ったノート', '', '```js', 'const x = 1;', '```', '', '続き'].join('\r\n');
    const id = openCodeFenceAt(crlfBody, 2);
    expect(id, 'CRLF の枠を開けなかった').not.toBeNull();
    expect(id!.original).toBe('const x = 1;');

    const r = replaceCodeFenceContent(crlfBody, id!, 'const x = 2;\nconst y = 3;');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body).toBe(
        ['# Windows で作ったノート', '', '```js', 'const x = 2;', 'const y = 3;', '```', '', '続き'].join('\r\n'),
      );
      expect(r.body.includes('\r\n')).toBe(true);
    }
  });
});

/**
 * 🔴 #2253 / #2254(外部レビュー Q-018 / Q-019): 行番号は「どの枠か」の証拠にならない。
 *   開いたときの「同じ身元の枠の数 + 何番目か + 上の見出しの道」で確かめる。
 */
describe('locateCodeFence:同じ中身の枠を取り違えない(#2253)', () => {
  const base = ['# 手順', '', '## メモ', '', 'めも', '', '## A', '', '```sh', 'todo', '```', '', '## B', '', '```sh', 'todo', '```'];
  const body = base.join('\n');
  const shiftBy = (k: number): string =>
    [...base.slice(0, 5), ...Array.from({ length: k }, (_, i) => `追記${String(i)}`), ...base.slice(5)].join('\n');

  it('開くとき、同じ身元の枠の数・何番目か・上の見出しの道を控える', () => {
    const id = openCodeFenceAt(body, 14)!;
    expect(id.count).toBe(2);
    expect(id.index).toBe(1);
    expect(id.path).toBe('# 手順\n## B');
  });

  it('🔴 上に何行足されても、開いた枠(B)に決まる ── 5 行でちょうど A が開いたときの行に来ても A へ書かない(Q-018)', () => {
    const id = openCodeFenceAt(body, 14)!;
    for (let k = 0; k <= 8; k += 1) {
      const r = locateCodeFence(shiftBy(k), id);
      expect(r.ok, `${String(k)} 行足したら断った`).toBe(true);
      if (r.ok) expect(r.fence.start, `${String(k)} 行足したら別の枠に決めた`).toBe(14 + k);
    }
    const w = replaceCodeFenceContent(shiftBy(5), id, 'NEW');
    expect(w.ok).toBe(true);
    if (w.ok) {
      const lines = w.body.split('\n');
      expect(lines[14 + 5 + 1], 'B に書いていない').toBe('NEW');
      expect(lines[8 + 5 + 1], 'A を書き換えた').toBe('todo');
    }
  });

  it('🔴 欄を開いている間に、もう 1 つの同じ枠の中身が変わったら(数が減った)書かずに断る(Q-018 の形 2)', () => {
    const id = openCodeFenceAt(body, 14)!;
    const aChanged = body.replace('## A\n\n```sh\ntodo', '## A\n\n```sh\n変わった');
    expect(locateCodeFence(aChanged, id)).toEqual({ ok: false, reason: 'missing' });
  });

  it('🔴 同じ中身の枠が入れ替わった(見出しの道が違う)ら断る', () => {
    const id = openCodeFenceAt(body, 14)!;
    const swapped = ['# 手順', '', '## B', '', '```sh', 'todo', '```', '', '## A', '', '```sh', 'todo', '```'].join('\n');
    expect(locateCodeFence(swapped, id)).toEqual({ ok: false, reason: 'ambiguous' });
  });

  it('🔴 枠が 1 つなら、上に行や見出しが増えても見つける(Q-019)', () => {
    const one = ['# 手順', '', '## A', '', '```sh', 'todo', '```'].join('\n');
    const id = openCodeFenceAt(one, 4)!;
    const r = locateCodeFence(['# 新しい見出し', '', '追記', ...one.split('\n')].join('\n'), id);
    expect(r.ok && r.fence.start).toBe(7);
  });

  it('物差しを持たない古い控えは、同じ枠が 1 個のときだけ決める(行では決めない)', () => {
    const old = { line: 14, openLine: '```sh', original: 'todo', quote: 0 };
    expect(locateCodeFence(body, old)).toEqual({ ok: false, reason: 'ambiguous' });
    const one = ['```sh', 'todo', '```'].join('\n');
    expect(locateCodeFence(one, { ...old, line: 9 }).ok).toBe(true);
  });
});
