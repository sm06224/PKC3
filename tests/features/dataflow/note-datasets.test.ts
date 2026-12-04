/**
 * 🔴 **ノート内データフロー:名前付きデータセットの抽出**(#2115 PR-2)。
 *
 * 守る主張:
 * 1. csv / tsv / psv の名前付きの囲みだけを拾い、列名と列の型を既存の正本(`csvColumnNames` / `numericColumns`)で決める
 * 2. Markdown の表は直前(空行 0〜1 行)の `<!-- dataset: x -->` / `<!-- name=x -->` があるときだけ拾う
 * 3. 添付は明示の宣言と、リンクからの自動候補(明示が勝つ・ぶつかれば静かに譲る)
 * 4. 使えない名前・重なった名前・大きすぎる表は黙って捨てず、理由を `diagnostics` に出す
 */
import { describe, expect, it } from 'vitest';
import {
  collectImplicitAssetDatasets,
  extractNoteDatasets,
  type NoteAssetDataset,
  type NoteDataset,
  type NoteInlineDataset,
} from '../../../src/features/dataflow';
import { CSV_TABLE_CELLS_MAX } from '../../../src/features/query/csv-tables';
import { renderMarkdown } from '../../../src/features/markdown/markdown-render';

const F = '```';
const body = (...lines: string[]): string => lines.join('\n');
const inline = (d: NoteDataset | undefined): NoteInlineDataset => {
  if (d === undefined || d.kind === 'asset') throw new Error(`inline ではない: ${JSON.stringify(d)}`);
  return d;
};
const asset = (d: NoteDataset | undefined): NoteAssetDataset => {
  if (d === undefined || d.kind !== 'asset') throw new Error(`asset ではない: ${JSON.stringify(d)}`);
  return d;
};

describe('csv / tsv / psv の囲み', () => {
  it('名前付きの csv を拾い、列名と型を決める(007 / 1,200 は字・120 / -3.5 は数)', () => {
    const r = extractNoteDatasets(
      body(
        '# 見出し',
        `${F}csv name=売上`,
        'コード,金額,数量,単価',
        '007,"1,200",120,-3.5',
        '010,300,4,2',
        F,
      ),
    );
    expect(r.diagnostics).toEqual([]);
    const d = inline(r.datasets[0]);
    expect(d).toMatchObject({ kind: 'csv', name: '売上', line: 1, implicit: false });
    expect(d.columns).toEqual(['コード', '金額', '数量', '単価']);
    expect(d.types).toEqual(['TEXT', 'TEXT', 'REAL', 'REAL']);
    expect(d.rows).toEqual([
      ['007', '1,200', '120', '-3.5'],
      ['010', '300', '4', '2'],
    ]);
  });

  it('tsv / psv も読み、区切り字は言語に従う', () => {
    const r = extractNoteDatasets(
      body(`${F}tsv name=t`, 'a\tb', '1\t2', F, '', `${F}psv name=p`, 'x|y', '3|4', F),
    );
    expect(r.datasets.map((d) => [d.kind, d.name])).toEqual([
      ['tsv', 't'],
      ['psv', 'p'],
    ]);
    expect(inline(r.datasets[0]).rows).toEqual([['1', '2']]);
    expect(inline(r.datasets[1]).columns).toEqual(['x', 'y']);
  });

  it('noheader は col1.. の列名にし、1 行目もデータにする', () => {
    const d = inline(extractNoteDatasets(body(`${F}csv name=n noheader`, '1,2', '3,4', F)).datasets[0]);
    expect(d.columns).toEqual(['col1', 'col2']);
    expect(d.rows).toEqual([
      ['1', '2'],
      ['3', '4'],
    ]);
  });

  it('列名の重なりは _2 で逃がし、余り列は 列3 にする(足りない升は空)', () => {
    const d = inline(extractNoteDatasets(body(`${F}csv name=w`, 'a,A', '1,2,3', '4', F)).datasets[0]);
    expect(d.columns).toEqual(['a', 'A_2', '列3']);
    expect(d.rows).toEqual([
      ['1', '2', '3'],
      ['4', '', ''],
    ]);
  });

  it('⚠ _note / _lid を勝手に混ぜない(単一ノート)', () => {
    const d = inline(extractNoteDatasets(body(`${F}csv name=s`, 'x', '1', F)).datasets[0]);
    expect(d.columns).toEqual(['x']);
  });

  it('名前の無い囲み・csv 以外の囲みは拾わない', () => {
    const r = extractNoteDatasets(body(`${F}csv`, 'a', '1', F, `${F}js name=x`, 'a', F));
    expect(r.datasets).toEqual([]);
    expect(r.diagnostics).toEqual([]);
  });

  it('引用の中の囲みも拾う', () => {
    const d = inline(extractNoteDatasets(body(`> ${F}csv name=q`, '> a,b', '> 1,2', `> ${F}`)).datasets[0]);
    expect(d.rows).toEqual([['1', '2']]);
  });

  it('frontmatter の中の柵は数えない', () => {
    const r = extractNoteDatasets(body('---', 'x: 1', '---', `${F}csv name=f`, 'a', '1', F));
    expect(r.datasets.map((d) => [d.name, d.line])).toEqual([['f', 3]]);
  });

  it('🔴 升の上限を超えたら黙って切らず断る', () => {
    const cols = 1000;
    const rowsN = Math.floor(CSV_TABLE_CELLS_MAX / cols) + 1;
    const header = Array.from({ length: cols }, (_, i) => `c${String(i)}`).join(',');
    const row = Array.from({ length: cols }, () => '1').join(',');
    const r = extractNoteDatasets(
      body(`${F}csv name=big`, header, ...Array.from({ length: rowsN }, () => row), F),
    );
    expect(r.datasets).toEqual([]);
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0]).toMatchObject({ kind: 'too-large', name: 'big', line: 0 });
    expect(r.diagnostics[0]?.why).toContain(String(CSV_TABLE_CELLS_MAX));
  });

  it('上限ちょうどは受ける(境界)', () => {
    const cols = 1000;
    const rowsN = CSV_TABLE_CELLS_MAX / cols;
    const header = Array.from({ length: cols }, (_, i) => `c${String(i)}`).join(',');
    const row = Array.from({ length: cols }, () => '1').join(',');
    const r = extractNoteDatasets(
      body(`${F}csv name=edge`, header, ...Array.from({ length: rowsN }, () => row), F),
    );
    expect(r.diagnostics).toEqual([]);
    expect(inline(r.datasets[0]).rows).toHaveLength(rowsN);
  });

  it('空の囲みは empty の診断', () => {
    const r = extractNoteDatasets(body(`${F}csv name=e`, F));
    expect(r.datasets).toEqual([]);
    expect(r.diagnostics.map((d) => d.kind)).toEqual(['empty']);
  });

  it('見出しに asset: があれば添付のデータセットになる', () => {
    const r = extractNoteDatasets(body(`${F}tsv name=a noheader asset:ast-1`, F));
    expect(asset(r.datasets[0])).toMatchObject({ assetKey: 'ast-1', format: 'tsv', noHeader: true, implicit: false });
  });
});

describe('名前の検査', () => {
  it.each([
    ['entries', '中の仕組み'],
    ['sqlite_x', 'sqlite_'],
    ['ｓａｌｅｓ', '全角'],
    ['a-b', '文字・数字・_'],
  ])('%s は invalid-name(理由つき)', (name, piece) => {
    const r = extractNoteDatasets(body(`${F}csv name=${name}`, 'a', '1', F));
    expect(r.datasets).toEqual([]);
    expect(r.diagnostics[0]).toMatchObject({ kind: 'invalid-name', name, line: 0 });
    expect(r.diagnostics[0]?.why).toContain(piece);
  });

  it('同じ名前は先を採り、後を duplicate-name にする(大小は ASCII だけ畳む)', () => {
    const r = extractNoteDatasets(
      body(`${F}csv name=Sales`, 'a', '1', F, `${F}csv name=sales`, 'a', '2', F),
    );
    expect(r.datasets.map((d) => d.name)).toEqual(['Sales']);
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0]).toMatchObject({ kind: 'duplicate-name', name: 'sales', line: 4 });
    expect(inline(r.datasets[0]).rows).toEqual([['1']]);
  });
});

describe('Markdown の表', () => {
  const table = ['| 地域 | 金額 |', '|---|---|', '| 東 | 100 |', '| 西 | 007 |'];

  it.each([
    ['<!-- dataset: 地域表 -->', 0],
    ['<!--dataset:地域表-->', 0],
    ['  <!-- DATASET : 地域表 -->  ', 0],
    ['<!-- name=地域表 -->', 0],
    ['<!-- Name = 地域表 -->', 0],
    ['<!-- dataset: 地域表 -->', 1],
  ])('%s(空行 %d 行)を名前として読む', (comment, blanks) => {
    const r = extractNoteDatasets(body(comment, ...Array.from({ length: blanks }, () => ''), ...table));
    expect(r.diagnostics).toEqual([]);
    const d = inline(r.datasets[0]);
    expect(d).toMatchObject({ kind: 'markdown', name: '地域表', line: 1 + blanks });
    expect(d.columns).toEqual(['地域', '金額']);
    expect(d.types).toEqual(['TEXT', 'TEXT']);
    expect(d.rows).toEqual([
      ['東', '100'],
      ['西', '007'],
    ]);
  });

  it('空行 2 行は離れすぎ(表は拾わず、コメントは orphan-label)', () => {
    const r = extractNoteDatasets(body('<!-- dataset: x -->', '', '', ...table));
    expect(r.datasets).toEqual([]);
    expect(r.diagnostics).toEqual([expect.objectContaining({ kind: 'orphan-label', name: 'x', line: 0 })]);
  });

  it('コメントの無い表は拾わない', () => {
    expect(extractNoteDatasets(body(...table)).datasets).toEqual([]);
  });

  it('🔴 コードブロックの中のコメントと表は拾わない', () => {
    const r = extractNoteDatasets(body(`${F}md`, '<!-- dataset: x -->', ...table, F));
    expect(r.datasets).toEqual([]);
    expect(r.diagnostics).toEqual([]);
  });

  it('🔴 コードブロックの中のコメントは、その外の直後の表に付かない', () => {
    const r = extractNoteDatasets(body(`${F}md`, '<!-- dataset: x -->', F, ...table));
    expect(r.datasets).toEqual([]);
  });

  it('数の列は REAL(空の升は判定から外す)', () => {
    const d = inline(
      extractNoteDatasets(body('<!-- dataset: n -->', '| a | b |', '|---|---|', '| 1 | x |', '|  | y |')).datasets[0],
    );
    expect(d.types).toEqual(['REAL', 'TEXT']);
  });

  it('引用の中の表は、同じ深さのコメントで名前が付く', () => {
    const r = extractNoteDatasets(body('> <!-- dataset: q -->', ...table.map((l) => `> ${l}`)));
    expect(inline(r.datasets[0]).rows).toHaveLength(2);
  });

  it.each(['%% dataset: 地域表 %%', '%%name=地域表%%', '  %% DATASET : 地域表 %%  '])(
    '隠しメモ %s も名前として読む',
    (memo) => {
      const r = extractNoteDatasets(body(memo, ...table));
      expect(r.diagnostics).toEqual([]);
      expect(inline(r.datasets[0])).toMatchObject({ name: '地域表', line: 1 });
    },
  );

  it('`\\%%`(字のままの %%)・%%% の塊は名前ではない', () => {
    expect(extractNoteDatasets(body('\\%% dataset: x %%', ...table)).datasets).toEqual([]);
    expect(extractNoteDatasets(body('%%% dataset: x %%%', ...table)).datasets).toEqual([]);
  });

  it('🔑 隠しメモの名前は、描いた本文を 1 バイトも変えない(見た目 0 変化)', () => {
    const plain = renderMarkdown(body('', ...table));
    const named = renderMarkdown(body('%% dataset: 地域表 %%', ...table));
    expect(named).toContain('<table');
    expect(named).not.toContain('地域表');
    expect(named).toBe(plain);
  });

  it('🔴 データセットの名前のコメント単独の行は描画で隠れる(<!-- --> も %% %% も。PR-3)', () => {
    for (const label of ['<!-- dataset: 地域表 -->', '<!-- name=地域表 -->', '%% dataset: 地域表 %%', '%% name=地域表 %%']) {
      const named = renderMarkdown(body(label, ...table));
      expect(named).not.toContain('地域表');
      expect(named).not.toContain('&lt;!--');
      // 表そのものは壊れない
      expect(named).toContain('<table');
    }
    // 引用の中でも隠れる(引用は残る)
    const quoted = renderMarkdown(body('> <!-- dataset: 引用表 -->', '> 本文'));
    expect(quoted).not.toContain('引用表');
    expect(quoted).toContain('<blockquote');
  });

  it('⚠ ほかの HTML コメント・タグは今までどおり字のまま出る(html: false を保つ)', () => {
    const other = renderMarkdown(body('<!-- ただのメモ -->', '<b>太字</b>', '<!-- dataset: a --> あとがき -->'));
    expect(other).toContain('&lt;!-- ただのメモ --&gt;');
    expect(other).toContain('&lt;b&gt;太字&lt;/b&gt;');
    // 閉じた後ろに字のある行は名前のコメント単独の行ではない(隠さない)
    expect(other).toContain('あとがき');
    // 囲みの中の名前のコメントは字のまま
    const fenced = renderMarkdown(body('```text', '<!-- dataset: 囲み -->', '```'));
    expect(fenced).toContain('&lt;!-- dataset: 囲み --&gt;');
  });
});

describe('添付の csv', () => {
  it('明示の宣言 <!-- dataset: 名前=asset:鍵 -->', () => {
    const r = extractNoteDatasets(body('本文', '<!-- dataset: 売上=asset:ast-abc_1.v2 -->'));
    expect(asset(r.datasets[0])).toMatchObject({ name: '売上', assetKey: 'ast-abc_1.v2', line: 1, implicit: false });
  });

  it('鍵が空・読めない字なら invalid-asset', () => {
    const r = extractNoteDatasets(body('<!-- dataset: a=asset: -->', '<!-- dataset: b=asset:x/y -->'));
    expect(r.datasets).toEqual([]);
    expect(r.diagnostics.map((d) => [d.kind, d.name])).toEqual([
      ['invalid-asset', 'a'],
      ['invalid-asset', 'b'],
    ]);
  });

  it('リンク [売上.csv](asset:k) は自動の候補(implicit)', () => {
    const r = extractNoteDatasets(body('明細は [売上.csv](asset:ast-1) と [在庫.TSV](asset:ast-2)'));
    expect(r.datasets.map((d) => [d.name, asset(d).assetKey, asset(d).format, asset(d).implicit])).toEqual([
      ['売上', 'ast-1', 'csv', true],
      ['在庫', 'ast-2', 'tsv', true],
    ]);
  });

  it('画像・インラインコード・コードブロックの中・csv 以外の拡張子は候補にしない', () => {
    const r = extractNoteDatasets(
      body('![a.csv](asset:k1) `[b.csv](asset:k2)` [c.txt](asset:k3)', F, '[d.csv](asset:k4)', F),
    );
    expect(r.datasets).toEqual([]);
  });

  it('🔑 明示が勝ち、同じ名前の自動候補は静かに譲る(診断も出さない)', () => {
    const r = extractNoteDatasets(body(`${F}csv name=売上`, 'a', '1', F, '[売上.csv](asset:ast-9)'));
    expect(r.datasets).toHaveLength(1);
    expect(r.datasets[0]?.kind).toBe('csv');
    expect(r.diagnostics).toEqual([]);
  });

  it('taken(ビューの名前)にも譲る', () => {
    expect(collectImplicitAssetDatasets('[v.csv](asset:k)', ['V'])).toEqual([]);
  });

  it('別の鍵を指す同じ名前のリンクは両方とも譲る / 同じ鍵なら 1 つ', () => {
    expect(collectImplicitAssetDatasets(body('[a.csv](asset:k1)', '[a.csv](asset:k2)'))).toEqual([]);
    const same = collectImplicitAssetDatasets(body('[a.csv](asset:k1)', '[a.csv](asset:k1)'));
    expect(same.map((d) => [d.name, d.line])).toEqual([['a', 0]]);
  });

  it('使えない名前のリンク(予約語・記号)は静かに候補から外す', () => {
    const r = extractNoteDatasets(body('[entries.csv](asset:k1) [a b.csv](asset:k2)'));
    expect(r.datasets).toEqual([]);
    expect(r.diagnostics).toEqual([]);
  });
});

describe('🔴 Parquet / JSON / NDJSON の添付(v4.2 PR-7)', () => {
  it('リンク [売上.parquet] / [ログ.json] / [記録.ndjson] / [記録2.jsonl] は自動の候補(形式は拡張子)', () => {
    const r = extractNoteDatasets(
      body('[売上.parquet](asset:k1) [ログ.JSON](asset:k2)', '[記録.ndjson](asset:k3) [記録2.jsonl](asset:k4)'),
    );
    expect(r.datasets.map((d) => [d.name, asset(d).assetKey, asset(d).format, asset(d).implicit])).toEqual([
      ['売上', 'k1', 'parquet', true],
      ['ログ', 'k2', 'json', true],
      ['記録', 'k3', 'ndjson', true],
      ['記録2', 'k4', 'ndjson', true],
    ]);
  });

  it('明示の宣言の末尾に形式を書ける(%% と <!-- --> の両方・語は大小を問わない)', () => {
    const r = extractNoteDatasets(
      body(
        '%% dataset: センサー=asset:k1 parquet %%',
        '<!-- dataset: ログ=asset:k2 JSON -->',
        '%% dataset: 記録=asset:k3 jsonl %%',
        '%% dataset: 表=asset:k4 tsv %%',
      ),
    );
    expect(r.diagnostics).toEqual([]);
    expect(r.datasets.map((d) => [d.name, asset(d).assetKey, asset(d).format])).toEqual([
      ['センサー', 'k1', 'parquet'],
      ['ログ', 'k2', 'json'],
      ['記録', 'k3', 'ndjson'],
      ['表', 'k4', 'tsv'],
    ]);
  });

  it('🔑 形式を書かない宣言は、同じ鍵を指す本文のリンクの拡張子で補う(無ければ csv)', () => {
    const r = extractNoteDatasets(body('%% dataset: センサー=asset:k1 %%', '%% dataset: 他=asset:k9 %%', '元は [foo.parquet](asset:k1)'));
    const byName = new Map(r.datasets.map((d) => [d.name, asset(d).format]));
    expect(byName.get('センサー')).toBe('parquet');
    expect(byName.get('他')).toBe('csv');
    // 自動の候補 foo も別の名前として並ぶ(明示とは名前が違う)
    expect(byName.get('foo')).toBe('parquet');
  });

  it('同じ鍵を別の形式で指すリンクが在れば補わない(csv のまま)・書いた形式が勝つ', () => {
    const r = extractNoteDatasets(
      body('%% dataset: x=asset:k1 %%', '%% dataset: y=asset:k1 json %%', '[a.parquet](asset:k1) [b.csv](asset:k1)'),
    );
    const byName = new Map(r.datasets.map((d) => [d.name, asset(d).format]));
    expect(byName.get('x')).toBe('csv');
    expect(byName.get('y')).toBe('json');
  });

  it('形式の語でない末尾は鍵の一部として読む(空白入りの鍵は今までどおり invalid-asset)', () => {
    const r = extractNoteDatasets(body('%% dataset: x=asset:k1 xlsx %%'));
    expect(r.datasets).toEqual([]);
    expect(r.diagnostics.map((d) => d.kind)).toEqual(['invalid-asset']);
  });

  it('🔴 囲み ```parquet name=x asset:k / ```json name=y asset:k / ```ndjson はデータセット', () => {
    const r = extractNoteDatasets(
      body(`${F}parquet name=センサー asset:k1`, F, `${F}json name=ログ asset:k2`, F, `${F}jsonl asset:k3 name=記録`, F),
    );
    expect(r.diagnostics).toEqual([]);
    expect(r.datasets.map((d) => [d.name, asset(d).assetKey, asset(d).format, asset(d).implicit])).toEqual([
      ['センサー', 'k1', 'parquet', false],
      ['ログ', 'k2', 'json', false],
      ['記録', 'k3', 'ndjson', false],
    ]);
  });

  it('🔴 ふつうの ```json のコードブロック(名前だけ・添付だけ・どちらも無い)には一切触れない', () => {
    const r = extractNoteDatasets(
      body(`${F}json`, '{"a":1}', F, `${F}json name=x`, '{"a":1}', F, `${F}json asset:k`, F, `${F}js name=y asset:k`, F),
    );
    expect(r.datasets).toEqual([]);
    expect(r.diagnostics).toEqual([]);
  });

  it('囲みの asset: が 2 つなら invalid-asset(黙って片方を選ばない)', () => {
    const r = extractNoteDatasets(body(`${F}parquet name=x asset:a asset:b`, F));
    expect(r.datasets).toEqual([]);
    expect(r.diagnostics.map((d) => [d.kind, d.name])).toEqual([['invalid-asset', 'x']]);
  });
});

describe('🔴 csv の式は表示と同じ正本で評価した値として渡す(#2162 §2)', () => {
  it('式の列は数(REAL)になり、=SUM(B2:B3) / =B2*C2 は表示と同じ升を指す(見出しの行 = 1 行目)', () => {
    const r = extractNoteDatasets(
      body(`${F}csv name=売上`, '品目,単価,数量,金額', 'りんご,120,3,=B2*C2', 'みかん,80,5,=B3*C3', '小計,=SUM(B2:B3),=SUM(C2:C3),=SUM(D2:D3)', F),
    );
    const d = inline(r.datasets[0]);
    expect(d.rows).toEqual([
      ['りんご', '120', '3', '360'],
      ['みかん', '80', '5', '400'],
      ['小計', '200', '8', '760'],
    ]);
    expect(d.types).toEqual(['TEXT', 'REAL', 'REAL', 'REAL']);
    expect(r.diagnostics).toEqual([]);
  });

  it('noheader では 1 行目がデータの先頭(=A1 は 1 行目の升)', () => {
    const r = extractNoteDatasets(body(`${F}csv name=x noheader`, '10,=A1*2', '5,=A2+A1', F));
    const d = inline(r.datasets[0]);
    expect(d.columns).toEqual(['col1', 'col2']);
    expect(d.rows).toEqual([
      ['10', '20'],
      ['5', '15'],
    ]);
    expect(d.types).toEqual(['REAL', 'REAL']);
  });

  it('小数の答えは桁区切りの無い素の字(数の列のまま)', () => {
    const r = extractNoteDatasets(body(`${F}csv name=x`, 'a,b', '1000,=A2/3', F));
    const d = inline(r.datasets[0]);
    expect(d.rows[0]?.[1]).toBe('333.333333333');
    expect(d.types).toEqual(['REAL', 'REAL']);
  });

  it('🔴 0 除算・循環は落ちずに空の升 + 断らない診断(formula-error)を 1 件', () => {
    const r = extractNoteDatasets(body(`${F}csv name=割合`, 'a,b,c', '10,=A2/0,=C3', '5,1,=C2', F));
    const d = inline(r.datasets[0]);
    expect(d.rows).toEqual([
      ['10', '', ''],
      ['5', '1', ''],
    ]);
    // 空の升は数の列を字の列に落とさない
    expect(d.types).toEqual(['REAL', 'REAL', 'TEXT']);
    expect(r.diagnostics).toHaveLength(1);
    const diag = r.diagnostics[0]!;
    expect(diag).toMatchObject({ kind: 'formula-error', name: '割合', line: 0 });
    expect(diag.why).toContain('B2: #DIV/0!');
    expect(diag.why).toContain('#CYCLE!');
    expect(diag.why).toContain('3 か所');
  });

  it('式の無い表は従来と完全に同じ(字・型・診断)/ `\'` で始まる升は字のまま', () => {
    const src = body(`${F}csv name=x`, 'a,b', "1,'=A2", '2,3', F);
    const r = extractNoteDatasets(src);
    const d = inline(r.datasets[0]);
    expect(d.rows).toEqual([
      ['1', "'=A2"],
      ['2', '3'],
    ]);
    expect(d.types).toEqual(['REAL', 'TEXT']);
    expect(r.diagnostics).toEqual([]);
  });

  it('原文は 1 バイトも書き換えない(同じ本文から何度読んでも同じ)', () => {
    const src = body(`${F}csv name=x`, 'a,b', '1,=A2+1', F);
    const before = src.slice();
    extractNoteDatasets(src);
    expect(src).toBe(before);
    expect(renderMarkdown(src)).toContain('2');
  });
});
