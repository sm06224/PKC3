/** @vitest-environment node */
/**
 * 🔴 **本文の csv を SQL から引ける形にする判断**(#681 段③)。
 *
 * ⚠ 実際に engine へ載せる所は `tests/adapter/storage-worker.test.ts` が
 *   **実物の sqlite で**見る。ここが見るのは**判断**である ──
 *   名前を受けるか / 列の名前をどう直すか / 打った字にその名前が出ているか。
 *
 * 🔑 分けている理由:worker の test は 1 件が重い(DB を通す)ので、
 *   総当たりに近い形はこちらへ置く(CLAUDE.md「起動を 1 つ足すと以後すべての回に効く」)。
 */
import { describe, expect, it } from 'vitest';
import {
  collectCsvTables,
  csvColumnNames,
  csvTableNameOf,
  csvTableNameRaw,
  csvTableNameWhy,
  csvTablesMentioned,
  csvCellsOverBudget,
  mergeCsvTables,
  validCsvTableName,
  CSV_TABLE_NAME_MAX,
  CSV_TABLE_CELLS_MAX,
  CSV_SOURCE_COLUMNS,
  CSV_DEFAULT_TABLE,
} from '../../src/features/query/csv-tables';
import type { CsvTableBlock } from '../../src/features/query/csv-tables';

const fence = (info: string, lines: readonly string[]): string =>
  ['```' + info, ...lines, '```', ''].join('\n');

describe('見出しから表の名前を読む', () => {
  it('name= を書いたときだけ名前が返る', () => {
    expect(csvTableNameOf('csv name=売上')).toBe('売上');
    expect(csvTableNameOf('csv noheader name=素')).toBe('素');
    expect(csvTableNameOf('csv')).toBeNull();
    expect(csvTableNameOf('')).toBeNull();
    expect(csvTableNameOf(null)).toBeNull();
  });

  /**
   * 🔴 **1 語目は名前にならない** ── ` ```csv ` の `csv` を名前と読むと、
   *   名前を付けていない囲みが**全部 `csv` という 1 つの表に混ざる**。
   */
  it('🔴 1 語目(csv / tsv / psv)は名前として読まない', () => {
    expect(csvTableNameOf('name=だめ')).toBeNull();
  });

  /**
   * 🔴 **全角の英数字の名前は受けない**(`sql-guard.ts` と噛み合わせる)。
   *
   * ⚠ 打った SQL は走らせる前に全角 → 半角へ直る(`normalizeSqlInput`)ので、
   *   全角で名付けた表は**どう打っても引けない** ── そして出るのは
   *   「そんな表は無い」だけで、理由は画面のどこにも出ない。
   * 🔑 受けなければ目録(`csv_tables`)にも出ないので、user はそこで気づける。
   */
  it('🔴 全角の英数字は名前にしない(打つと半角へ直るので永久に引けない)', () => {
    expect(validCsvTableName('ｓａｌｅｓ')).toBe(false);
    expect(validCsvTableName('ａ')).toBe(false);
    expect(validCsvTableName('１')).toBe(false);
    // ⚠ **対照群** ── 漢字・かなは直されないので受ける
    expect(validCsvTableName('売上')).toBe(true);
    expect(validCsvTableName('うりあげ')).toBe(true);
    expect(validCsvTableName('sales')).toBe(true);
  });

  it('⚠ 使えない字の名前は受けない(SQL に括らずに打てる字だけ)', () => {
    for (const bad of ['売 上', 'a"b', 'a-b', 'a.b', '', 'sqlite_x', 'x'.repeat(CSV_TABLE_NAME_MAX + 1)]) {
      expect(validCsvTableName(bad), `受けてはいけない名前: ${bad}`).toBe(false);
    }
    for (const ok of ['売上', 'sales', 'a_1', '_x', 'x'.repeat(CSV_TABLE_NAME_MAX)]) {
      expect(validCsvTableName(ok), `受けるべき名前: ${ok}`).toBe(true);
    }
    // ⚠ 見出しの語は空白で切れるので、名前に空白は**入りようがない**
    //   (`name=売 上` は `売` という名前と、`上` という知らない旗になる)
    expect(csvTableNameOf('csv name=売 上')).toBe('売');
    for (const bad of ['a"b', 'a-b', '', 'sqlite_x']) {
      expect(csvTableNameOf(`csv name=${bad}`), `受けてはいけない名前: ${bad}`).toBeNull();
    }
  });
});

describe('列の名前を直す', () => {
  /**
   * 🔴 **engine が落ちる形を、user に見せない**(重なった見出し / 空の見出し)。
   * ⚠ そのまま渡すと `duplicate column name` が出るが、それは
   *   **user が打っていない SQL の文句**である。
   */
  it('🔴 重なった見出し・空の見出しでも、打てる列名になる', () => {
    expect(csvColumnNames(['a', 'a', '', ' ', 'a'], CSV_SOURCE_COLUMNS)).toEqual(['a', 'a_2', 'col3', 'col4', 'a_3']);
  });

  /**
   * 🔴 **出所の列(`_note` / `_lid`)は必ず先頭に足す**ので、本文の見出しが
   *   同じ字でも重ならないようにする ── 重なると engine が
   *   `duplicate column name` で落ち、user が打っていない SQL の文句が出る。
   */
  it('🔴 _note / _lid と同じ見出しでも重ならない', () => {
    expect(csvColumnNames(['_note', '_lid'], CSV_SOURCE_COLUMNS)).toEqual(['_note_2', '_lid_2']);
    // 🔴 大文字小文字だけが違う列は sqlite では同じ名前(#1087)── 区別すると `duplicate column name` で落ちる
    expect(csvColumnNames(['ID', 'id', 'Id'], CSV_SOURCE_COLUMNS)).toEqual(['ID', 'id_2', 'Id_3']);
    // 先取りの列(`_NOTE` と書いた見出し)も同じ
    expect(csvColumnNames(['_NOTE'], CSV_SOURCE_COLUMNS)).toEqual(['_NOTE_2']);
    // ⚠ 畳むのは ASCII だけ(sqlite の照合と同じ)── 非 ASCII は別の名前のまま
    expect(csvColumnNames(['É', 'é'], CSV_SOURCE_COLUMNS)).toEqual(['É', 'é']);
  });

  it('⚠ 記号は _ に直し、頭の _ は落とす(打てる字にする)', () => {
    expect(csvColumnNames(['売上(円)', '1月'], CSV_SOURCE_COLUMNS)).toEqual(['売上_円_', '1月']);
  });
});

describe('本文から拾う', () => {
  const note = { lid: 'l1', title: 'メモ' };

  it('🔴 見出しより升の多い行の余りは「列3」の列になる(台帳 #1852 束 R1、依頼 263)', () => {
    const got = collectCsvTables(fence('csv name=余り', ['a,b', '1,2,3,4', '5,6']), note);
    expect(got[0]?.columns).toEqual(['a', 'b', '列3', '列4']);
    const merged = mergeCsvTables(got)[0]!;
    expect(merged.columns).toEqual(['_note', '_lid', 'a', 'b', '列3', '列4']);
    expect(merged.rows[0]).toEqual(['メモ', 'l1', '1', '2', '3', '4']);
    expect(merged.rows[1]).toEqual(['メモ', 'l1', '5', '6', null, null]);
  });

  it('名前つきの囲みだけを拾う', () => {
    const body = fence('csv name=売上', ['品名,数', 'りんご,3']) + fence('csv', ['a,b', '1,2']);
    const got = collectCsvTables(body, note);
    expect(got).toHaveLength(1);
    expect(got[0]?.name).toBe('売上');
    expect(got[0]?.columns).toEqual(['品名', '数']);
    expect(got[0]?.rows).toEqual([['りんご', '3']]);
  });

  it('🔑 unnamed を指定したときだけ、名前の無い囲みを既定の表名 csv で拾う(#681)', () => {
    const body = fence('csv name=売上', ['a', '1']) + fence('tsv', ['x\ty', '1\t2']);
    expect(collectCsvTables(body, note).map((b) => b.name)).toEqual(['売上']);
    const got = collectCsvTables(body, note, undefined, { unnamed: true });
    expect(got.map((b) => b.name)).toEqual(['売上', CSV_DEFAULT_TABLE]);
    expect(got[1]?.columns).toEqual(['x', 'y']);
    expect(validCsvTableName(CSV_DEFAULT_TABLE)).toBe(true);
  });

  it('noheader は col1 / col2 …(見出しを行として食わない)', () => {
    const got = collectCsvTables(fence('csv noheader name=素', ['あ,い', 'う,え']), note);
    expect(got[0]?.columns).toEqual(['col1', 'col2']);
    expect(got[0]?.rows).toEqual([
      ['あ', 'い'],
      ['う', 'え'],
    ]);
  });

  /** ⚠ frontmatter の中の囲みは本文ではない(起点は `fencesBelowFrontmatter` の 1 本)。 */
  it('⚠ frontmatter の下から数える', () => {
    const body = ['---', 'tags: [x]', '---', '', ...fence('csv name=下', ['a', '1']).split('\n')].join('\n');
    expect(collectCsvTables(body, note)[0]?.name).toBe('下');
  });

  it('⚠ 中身が空の囲みは表にしない', () => {
    expect(collectCsvTables(fence('csv name=空', []), note)).toEqual([]);
  });
});

describe('同じ名前を積む', () => {
  it('🔴 後の囲みで上書きしない ── 行が積まれ、出所が付く', () => {
    const a = collectCsvTables(fence('csv name=t', ['x', '1']), { lid: 'l1', title: 'A' });
    const b = collectCsvTables(fence('csv name=t', ['x', '2']), { lid: 'l2', title: 'B' });
    const [t] = mergeCsvTables([...a, ...b]);
    expect(t?.columns).toEqual(['_note', '_lid', 'x']);
    expect(t?.rows).toEqual([
      ['A', 'l1', '1'],
      ['B', 'l2', '2'],
    ]);
    expect(t?.blocks).toBe(2);
  });

  it('⚠ 列が食い違うときは和集合 ── 無い所は null(落とさない)', () => {
    const a = collectCsvTables(fence('csv name=t', ['x', '1']), { lid: 'l1', title: 'A' });
    const b = collectCsvTables(fence('csv name=t', ['y', '2']), { lid: 'l2', title: 'B' });
    const [t] = mergeCsvTables([...a, ...b]);
    expect(t?.columns).toEqual(['_note', '_lid', 'x', 'y']);
    expect(t?.rows).toEqual([
      ['A', 'l1', '1', null],
      ['B', 'l2', null, '2'],
    ]);
  });

  it('名前が違えば別の表になる', () => {
    const a = collectCsvTables(fence('csv name=t1', ['x', '1']), { lid: 'l1', title: 'A' });
    const b = collectCsvTables(fence('csv name=t2', ['x', '2']), { lid: 'l1', title: 'A' });
    expect(mergeCsvTables([...a, ...b]).map((t) => t.name)).toEqual(['t1', 't2']);
  });
});

describe('打った字に名前が出ているか', () => {
  const names = ['売上', 'sales', 't'];

  it('語として出ていれば拾う', () => {
    expect(csvTablesMentioned('SELECT * FROM 売上', names)).toEqual(['売上']);
    expect(csvTablesMentioned('select * from sales s', names)).toEqual(['sales']);
    expect(csvTablesMentioned('SELECT * FROM 売上 JOIN t ON 1', names)).toEqual(['売上', 't']);
  });

  /**
   * 🔴 **語の一部では拾わない** ── 拾うと、打っていない表を毎回組み立てる
   *   (`sales_2026` と書いた人が `sales` の組み立てを買わされる)。
   */
  it('🔴 語の一部では拾わない', () => {
    expect(csvTablesMentioned('SELECT * FROM 売上高', names)).toEqual([]);
    expect(csvTablesMentioned('SELECT * FROM sales_2026', names)).toEqual([]);
    expect(csvTablesMentioned('SELECT * FROM entries', names)).toEqual([]);
  });

  /** ⚠ 引用符や括弧の隣は語の切れ目である(そこを語の続きと読むと拾えなくなる)。 */
  it('⚠ 記号の隣でも拾う', () => {
    expect(csvTablesMentioned('SELECT * FROM "t"', names)).toEqual(['t']);
    expect(csvTablesMentioned('SELECT*FROM(t)', names)).toEqual(['t']);
  });
});

/**
 * 🔴 **重すぎる組み立ては断る**(#681 段③)。
 *
 * ⚠ 組み立ては `PRAGMA query_only` を掛ける**前**に走る ── 見張りはまだ張って
 *   いないので、**ここで断らないと止められない**(worker は DB の lease を
 *   握っているので、固まると保存ごと止まる)。
 */
describe('重すぎる組み立ては断る', () => {
  const table = (name: string, rows: number, cols: number) => ({
    name,
    columns: Array.from({ length: cols }, (_, i) => `c${String(i)}`),
    rows: Array.from({ length: rows }, () => Array.from({ length: cols }, () => 'x')),
    blocks: 1,
  });

  it('収まっていれば通す', () => {
    expect(csvCellsOverBudget([table('t', 10, 10)], 200)).toBeNull();
    // ⚠ **ちょうど**は通す(境で 1 つずれていないこと)
    expect(csvCellsOverBudget([table('t', 10, 20)], 200)).toBeNull();
  });

  it('🔴 超えたら断る ── 名前と上限を言う(切らない)', () => {
    const why = csvCellsOverBudget([table('売上', 11, 20)], 200);
    expect(why).not.toBeNull();
    expect(why, 'どの表かを言っていない').toContain('売上');
    expect(why, '上限を言っていない').toContain('200');
    expect(why, '次の一手を言っていない').toContain('分けて');
  });

  it('⚠ 合わせて超えたときは、超えた所の名前を言う', () => {
    const why = csvCellsOverBudget([table('先', 10, 10), table('後', 10, 11)], 200);
    expect(why).toContain('後');
  });

  it('🔴 #968: データ行 0 行でも、列が多すぎれば断る(行 × 列 が 0 になって素通りしない)', () => {
    expect(csvCellsOverBudget([table('広い', 0, 201)], 200), '見出しだけの広い表が素通り').not.toBeNull();
    // 対照群: 見出しだけでも、収まる幅なら通す(ちょうどは通す)
    expect(csvCellsOverBudget([table('広い', 0, 200)], 200)).toBeNull();
    expect(csvCellsOverBudget([table('狭い', 0, 3)], 200)).toBeNull();
  });

  it('⚠ 既定の上限が効いている(呼び側が渡し忘れても素通りしない)', () => {
    expect(csvCellsOverBudget([table('t', 1, 1)])).toBeNull();
    expect(csvCellsOverBudget([table('t', CSV_TABLE_CELLS_MAX, 2)])).not.toBeNull();
  });
});

/**
 * 🔴 **受けられない名前は、理由を言う**(#681 段③)。
 *
 * ⚠ 黙って落とすと、user に見えるのは「表が出てこない」だけである ──
 *   これは CLAUDE.md §4 の「いちばん気づけない外し方」そのものなので、
 *   **理由を画面の言葉で持つ**(目録の `why` 列に出る)。
 */
describe('受けられない名前の理由', () => {
  it('受けられる名前は空文字(理由が無い)', () => {
    expect(csvTableNameWhy('売上')).toBe('');
    expect(csvTableNameWhy('sales')).toBe('');
  });

  it('🔴 断る形ごとに、違う理由を言う', () => {
    expect(csvTableNameWhy('')).toContain('空');
    expect(csvTableNameWhy('x'.repeat(CSV_TABLE_NAME_MAX + 1))).toContain('長すぎ');
    expect(csvTableNameWhy('sqlite_x')).toContain('sqlite_');
    expect(csvTableNameWhy('ｓａｌｅｓ')).toContain('全角');
    expect(csvTableNameWhy('売上(2026)')).toContain('記号は使えません');
  });

  /**
   * 🔴 v4.2 PR-9 ⑥-2: 断る範囲(U+FF01〜U+FF5E)は英数字だけでなく**記号**も含む ── 文言を範囲に合わせ、
   *   引っかかった字を見せる(直す前は「全角の英数字は使えません」で、`売上＿2026` の `＿` が理由だと分からなかった)。
   */
  it('🔴 全角の記号も「全角の英数字・記号」として断り、引っかかった字を見せる', () => {
    const why = csvTableNameWhy('売上＿2026');
    expect(why).toContain('全角の英数字・記号は使えません');
    expect(why).toContain('「＿」');
    expect(csvTableNameWhy('ｓａｌｅｓ')).toContain('「ｓ」');
    // ⚠ 対照: 半角の記号は別の理由(全角とは言わない)
    expect(csvTableNameWhy('売上-2026')).not.toContain('全角');
  });

  /** ⚠ 理由は**次の一手**まで言う(「使えません」で止めない)。 */
  it('⚠ どう直せばよいかまで言う', () => {
    expect(csvTableNameWhy('ｓａｌｅｓ')).toContain('半角');
    expect(csvTableNameWhy('')).toContain('name=');
  });

  /** 🔑 生の字は**受けなくても**読める(目録に出すため)。 */
  it('🔑 生の字は、受けられなくても読める', () => {
    expect(csvTableNameRaw('csv name=売上(2026)')).toBe('売上(2026)');
    expect(csvTableNameOf('csv name=売上(2026)'), '受けてはいけない').toBeNull();
    expect(csvTableNameRaw('csv')).toBeNull();
  });
});

/**
 * 🔴 **列がいくら増えても、掛かる時間は列に比例するだけ**(#968)。
 *
 * ## 何が起きていたか
 *
 * 列の重複除去が `columns.includes(c)` で、**列数の 2 乗**だけ比べていた。
 * ⚠ しかもここは**その本文を書いた後、どんな軽い問い合わせを打っても毎回**走る
 * (`buildCsvTables` は打った SQL に関係なく走る)── user には
 * 「SQL の面が重い」としか見えず、**理由がどこにも出ない**。
 *
 * | 列(データ行 0 行) | 直す前 | 直した後 |
 * |---|---|---|
 * | 8,000 | 200.4 ms | **5.2 ms** |
 * | 16,000 | 554.5 ms | 11.8 ms |
 * | 32,000 | 🔴 **2,510.1 ms** | **18.8 ms** |
 *
 * ## ⚠ 時間で pin するときは、差を桁で稼ぐ
 *
 * 🔑 下の上限(**1 秒**)は、直した後の実測(18.8 ms)の **50 倍以上**の余裕がある。
 *   ⚠ それでも**直す前は 2.5 秒**なので、2 乗へ戻す変異は必ず落ちる
 *   ── 端末の速さが 2 倍ぶれても向きは変わらない(CLAUDE.md §2「差は桁で稼ぐ」)。
 * ⚠ **速さを主張する test にはしない** ── ここが見ているのは
 *   「**列数の 2 乗になっていない**」という形だけである。
 */
describe('列が多くても重くならない(#968)', () => {
  const wide = (n: number, prefix = 'c'): CsvTableBlock =>
    ({
      name: 't',
      noteTitle: 'n',
      lid: 'l',
      columns: Array.from({ length: n }, (_, i) => `${prefix}${i}`),
      rows: [],
    }) as unknown as CsvTableBlock;

  it('🔴 32,000 列でも 1 秒を超えない(2 乗へ戻すと 2.5 秒かかる)', () => {
    const t0 = performance.now();
    const out = mergeCsvTables([wide(32_000)]);
    const ms = performance.now() - t0;
    // ⚠ 前提の assert ── 列を数えていなければ、速いのは当たり前である
    expect(out[0]!.columns.length, '列を 1 つも拾えていない(この test は何も見ていない)').toBe(
      32_000 + CSV_SOURCE_COLUMNS.length,
    );
    expect(ms, `2 乗へ戻っている(${ms.toFixed(0)}ms)`).toBeLessThan(1000);
  });

  /**
   * 🔑 **速くしたぶん、結果が変わっていないこと**を別に見る ──
   *   `Set` は「見たかどうか」だけに使い、**並びは元のまま**である。
   */
  it('🔴 重複は落ちるが、並びは最初に出てきた順のまま', () => {
    const a = { name: 't', noteTitle: 'n1', lid: 'l1', columns: ['z', 'a', 'z'], rows: [] };
    const b = { name: 't', noteTitle: 'n2', lid: 'l2', columns: ['a', 'm'], rows: [] };
    const out = mergeCsvTables([a, b] as unknown as CsvTableBlock[]);
    expect(out[0]!.columns).toEqual([...CSV_SOURCE_COLUMNS, 'z', 'a', 'm']);
  });
});
