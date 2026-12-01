/** @vitest-environment node */
/**
 * ブラウザの AI(WebMCP)に渡す道具 7 本(#1407 段① / 段④ / #2119 セクション B)。
 *
 * 守る主張:
 * 1. 名前・注釈(読むだけ / 結果が残る)・入力の形
 * 2. 🔴 探す・読むは**本文を返す**(裁定「許可すれば渡す」)── 本文の行を消せば落ちる
 * 3. 🔴 許可が無ければ**何も読まず・何も作らず** `isError` で返す(例外は投げない)
 * 4. 🔴 作る道は `pkc.createEntry` と同じ検査(`parseCreateEntryParams`)・同じ `createEntry`
 * 5. system 領域の ID は読ませない(見取りに無い ID は「見つからない」)
 * 6. 入力が間違っていれば、許可を聞く前に断る
 */
import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_APPEND_BUSY_TEXT,
  AGENT_APPEND_FAILED_TEXT,
  AGENT_APPEND_TIMEOUT_TEXT,
  AGENT_CREATE_FAILED_TEXT,
  AGENT_ORIGIN_LABEL,
  AGENT_RATE_LIMIT_TEXT,
  SEARCH_DEFAULT_LIMIT,
  SEARCH_MAX_LIMIT,
  AGENT_DISABLED_TEXT,
  DATA_MAX_CHARS,
  DATA_MAX_ROWS,
  INSPECT_MAX_SQL,
  buildAgentTools,
  clipDataRows,
  type AgentToolDeps,
} from '@adapter/transport/webmcp-tools';
import { readFileSync } from 'node:fs';
import { findFlag } from '@features/flags';
import { MAX_BODY, MAX_TITLE } from '@adapter/transport/create-entry-params';
import { MAX_PER_MINUTE } from '@adapter/transport/protocol';
import {
  AGENT_DENIED_TEXT,
  scopeOf,
  type AgentScope,
  type AgentTarget,
} from '@features/agent/agent-gate';
import type { ModelContextTool, ToolResult } from '@features/agent/webmcp-types';
import type { AppendOutcome } from '@adapter/state/append-settle';
import { setDataflowRunner } from '@adapter/ui/render/dataflow-engine';
import { DATAFLOW_VIEW_LIMITS, type DataflowEvalRequest } from '@features/dataflow/eval-request';

const SIGNAL = { signal: new AbortController().signal };

interface Note {
  title: string;
  archetype: string;
  updatedAt: string | null;
  body: string;
}

const NOTES: Record<string, Note> = {
  a1: { title: '買い物', archetype: 'text', updatedAt: '2026-10-01 10:00:00', body: '牛乳を買う\n\n#家事 #買い物' },
  b2: { title: '会議メモ', archetype: 'text', updatedAt: null, body: '---\ntags: [仕事]\n---\n議題は予算' },
  // 書き足しの種類の門(#1407 段④)── 追記欄と同じく、ノートとログだけ
  log: { title: '作業ログ', archetype: 'textlog', updatedAt: null, body: '## 2026-10-01 10:00:00\n始めた' },
  att: { title: '見積.pdf', archetype: 'attachment', updatedAt: null, body: '説明' },
  dir: { title: '資料', archetype: 'folder', updatedAt: null, body: '' },
  todo: { title: '買う', archetype: 'todo', updatedAt: null, body: '' },
  // 🔴 #2119: 構造とデータを読む道具の対象(データセット・ビュー・グラフ・添付・循環)
  df: {
    title: '売上の記録',
    archetype: 'text',
    updatedAt: null,
    body: [
      '# 売上',
      '```csv name=売上',
      '月,金額',
      ...Array.from({ length: 300 }, (_, i) => `${String(i + 1)},${String((i + 1) * 10)}`),
      '```',
      '```sql view=月別',
      'SELECT 月, sum(金額) AS 合計 FROM 売上 GROUP BY 月',
      '```',
      '```sql view=輪a',
      'SELECT * FROM 輪b',
      '```',
      '```sql view=輪b',
      'SELECT * FROM 輪a',
      '```',
      '```sql view=迷子',
      'SELECT * FROM 無い表',
      '```',
      '```chart',
      '{ "source": "view:月別", "title": "月別", "type": "bar" }',
      '```',
      '```chart',
      '{ "type": "line", "data": { "labels": ["a", "b"], "datasets": [{ "label": "x", "data": [1, 2] }] } }',
      '```',
      '```chart',
      '{ "source": "asset:ast-9", "type": "line" }',
      '```',
      '```chart',
      '{ 壊れている',
      '```',
    ].join('\n'),
  },
  ad: {
    title: '添付のデータ',
    archetype: 'text',
    updatedAt: null,
    body: ['%% dataset: 気温=asset:ast-1 csv %%'].join('\n'),
  },
};

function setup(over: Partial<AgentToolDeps> = {}, allow: boolean | ((s: AgentScope) => boolean) = true) {
  const calls = {
    /** 聞かれた範囲(read / write)。 */
    gate: [] as AgentScope[],
    /** 聞かれた中身(何を)と、渡された signal。 */
    targets: [] as AgentTarget[],
    signals: [] as Array<AbortSignal | undefined>,
    search: [] as Array<[string, number]>,
    bodies: [] as string[][],
    tags: 0,
    create: [] as Array<[unknown, string, string]>,
    append: [] as Array<[string, string, string | null]>,
    /** 書き足したと画面に知らせた回(字, 開く先)。 */
    notified: [] as Array<[string, string]>,
  };
  const deps: AgentToolDeps = {
    meta: (id) => {
      const n = NOTES[id];
      return n === undefined ? undefined : { title: n.title, archetype: n.archetype, updatedAt: n.updatedAt };
    },
    search: async (q, limit) => {
      calls.search.push([q, limit]);
      return { ids: ['a1', 'b2'], truncated: false };
    },
    bodies: async (ids) => {
      calls.bodies.push(ids);
      return new Map(ids.flatMap((id) => (NOTES[id] ? [[id, NOTES[id]!.body] as const] : [])));
    },
    tags: async () => {
      calls.tags++;
      return {
        groups: [
          { value: '家事', total: 3 },
          { value: '', total: 9 },
          { value: '仕事', total: 1 },
        ],
        omitted: 2,
      };
    },
    createEntry: (input, origin, via) => {
      calls.create.push([input, origin, via]);
      return 'lid-new' as string | null;
    },
    appendCheck: () => 'ok',
    notifyAppended: (message, lid) => {
      calls.notified.push([message, lid]);
    },
    append: async (id, text, heading) => {
      calls.append.push([id, text, heading]);
      return { ok: true } as AppendOutcome;
    },
    gate: async (t, signal) => {
      calls.gate.push(scopeOf(t));
      calls.targets.push(t);
      calls.signals.push(signal);
      return typeof allow === 'function' ? allow(scopeOf(t)) : allow;
    },
    ...over,
  };
  const tools = buildAgentTools(deps);
  const tool = (name: string): ModelContextTool => {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`道具が無い: ${name}`);
    return t;
  };
  return { calls, tools, tool };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (r: ToolResult): any => JSON.parse(r.content[0]!.text);

describe('道具の一覧', () => {
  it('7 本・名前は snake_case・注釈は「読むだけ」5 本 + 「結果が残る」2 本', () => {
    const { tools } = setup();
    expect(tools.map((t) => t.name)).toEqual([
      'pkc_search_notes',
      'pkc_read_note',
      'pkc_list_tags',
      'pkc_create_note',
      'pkc_append_note',
      'pkc_inspect_note',
      'pkc_read_note_data',
    ]);
    for (const t of tools) {
      expect(t.name).toMatch(/^[a-z]+(_[a-z]+)+$/);
      expect(t.description.length).toBeGreaterThan(10);
      expect(t.inputSchema.type).toBe('object');
    }
    const by = Object.fromEntries(tools.map((t) => [t.name, t.annotations ?? {}]));
    expect(by.pkc_search_notes).toMatchObject({ readOnlyHint: true, untrustedContentHint: true });
    expect(by.pkc_read_note).toMatchObject({ readOnlyHint: true, untrustedContentHint: true });
    expect(by.pkc_list_tags).toMatchObject({ readOnlyHint: true });
    expect(by.pkc_create_note).toMatchObject({ consequentialHint: true });
    expect(by.pkc_create_note).not.toHaveProperty('readOnlyHint');
    expect(by.pkc_append_note).toMatchObject({ consequentialHint: true });
    expect(by.pkc_append_note).not.toHaveProperty('readOnlyHint');
    expect(by.pkc_inspect_note).toMatchObject({ readOnlyHint: true, untrustedContentHint: true });
    expect(by.pkc_read_note_data).toMatchObject({ readOnlyHint: true, untrustedContentHint: true });
  });

  it('必須の入力: search は query / read は id / create は body', () => {
    const { tool } = setup();
    expect(tool('pkc_search_notes').inputSchema.required).toEqual(['query']);
    expect(tool('pkc_read_note').inputSchema.required).toEqual(['id']);
    expect(tool('pkc_create_note').inputSchema.required).toEqual(['body']);
    expect(tool('pkc_append_note').inputSchema.required).toEqual(['id', 'text']);
  });
});

describe('pkc_search_notes', () => {
  it('🔴 見つかったノートを本文つきで返す(id / title / kind / updatedAt / tags / body)', async () => {
    const { tool, calls } = setup();
    const r = await tool('pkc_search_notes').execute({ query: '買う' }, SIGNAL);
    expect(r.isError).toBeUndefined();
    const out = json(r);
    expect(out.truncated).toBe(false);
    expect(out.notes).toHaveLength(2);
    expect(out.notes[0]).toEqual({
      id: 'a1',
      title: '買い物',
      kind: 'text',
      updatedAt: '2026-10-01 10:00:00',
      tags: ['家事', '買い物'],
      // ⚠ 本文を返す行を消す変異がここで落ちる
      body: '牛乳を買う\n\n#家事 #買い物',
    });
    expect(out.notes[1].body).toBe('---\ntags: [仕事]\n---\n議題は予算');
    expect(out.notes[1].tags).toEqual(['仕事']);
    // 許可は read の 1 回
    expect(calls.gate).toEqual(['read']);
  });

  it('件数: 既定 10 / 上限 50 / 下限 1 / 小数は切り捨て', async () => {
    const { tool, calls } = setup();
    const t = tool('pkc_search_notes');
    await t.execute({ query: 'x' }, SIGNAL);
    await t.execute({ query: 'x', limit: 500 }, SIGNAL);
    await t.execute({ query: 'x', limit: 0 }, SIGNAL);
    await t.execute({ query: 'x', limit: 7.9 }, SIGNAL);
    expect(calls.search.map((c) => c[1])).toEqual([SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT, 1, 7]);
    expect(SEARCH_DEFAULT_LIMIT).toBe(10);
    expect(SEARCH_MAX_LIMIT).toBe(50);
  });

  it('切ったときは truncated: true で言う(黙って切らない)', async () => {
    const { tool } = setup({ search: async () => ({ ids: ['a1'], truncated: true }) });
    expect(json(await tool('pkc_search_notes').execute({ query: 'x' }, SIGNAL)).truncated).toBe(true);
  });

  it('🔴 見取りに無い ID(system 領域)が検索に混ざっても返さない・本文も取りにいかない', async () => {
    const { tool, calls } = setup({
      search: async () => ({ ids: ['sys-message', 'a1'], truncated: false }),
    });
    const out = json(await tool('pkc_search_notes').execute({ query: 'x' }, SIGNAL));
    expect(out.notes.map((n: { id: string }) => n.id)).toEqual(['a1']);
    expect(calls.bodies).toEqual([['a1']]);
  });

  it('本文が上限(MAX_BODY)を超えたら切って bodyTruncated で言う', async () => {
    const long = 'あ'.repeat(MAX_BODY + 5);
    const { tool } = setup({
      bodies: async (ids) => new Map(ids.map((id) => [id, long] as const)),
      search: async () => ({ ids: ['a1'], truncated: false }),
    });
    const n = json(await tool('pkc_search_notes').execute({ query: 'x' }, SIGNAL)).notes[0];
    expect(n.body).toHaveLength(MAX_BODY);
    expect(n.bodyTruncated).toBe(true);
    // 対照群: 切らなかったノートには印を付けない
    const { tool: t2 } = setup();
    expect(json(await t2('pkc_search_notes').execute({ query: 'x' }, SIGNAL)).notes[0]).not.toHaveProperty(
      'bodyTruncated',
    );
  });

  it('入力が間違っていれば、許可を聞く前に断る(query が空 / limit が数でない)', async () => {
    const { tool, calls } = setup();
    for (const input of [{}, { query: '' }, { query: '  ' }, { query: 3 }, { query: 'x', limit: 'many' }]) {
      const r = await tool('pkc_search_notes').execute(input, SIGNAL);
      expect(r.isError, JSON.stringify(input)).toBe(true);
    }
    expect(calls.gate).toEqual([]);
    expect(calls.search).toEqual([]);
  });
});

describe('pkc_read_note', () => {
  it('🔴 ID で 1 件を本文つきで返す', async () => {
    const { tool, calls } = setup();
    const r = await tool('pkc_read_note').execute({ id: 'b2' }, SIGNAL);
    expect(json(r)).toEqual({
      id: 'b2',
      title: '会議メモ',
      kind: 'text',
      updatedAt: null,
      tags: ['仕事'],
      body: '---\ntags: [仕事]\n---\n議題は予算',
    });
    expect(calls.gate).toEqual(['read']);
  });

  it('🔴 見取りに無い ID(system 領域のノート・存在しない ID)は読ませない。本文も取りにいかない', async () => {
    const { tool, calls } = setup();
    const r = await tool('pkc_read_note').execute({ id: 'sys-message' }, SIGNAL);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('見つかりません');
    expect(calls.bodies).toEqual([]);
  });

  it('見取りは在るのに本文が無い(消えた直後)も「見つかりません」', async () => {
    const { tool } = setup({ bodies: async () => new Map() });
    const r = await tool('pkc_read_note').execute({ id: 'a1' }, SIGNAL);
    expect(r.isError).toBe(true);
  });

  it('id が空・文字列でないときは、許可を聞く前に断る', async () => {
    const { tool, calls } = setup();
    for (const input of [{}, { id: '' }, { id: 1 }]) {
      expect((await tool('pkc_read_note').execute(input, SIGNAL)).isError).toBe(true);
    }
    expect(calls.gate).toEqual([]);
  });
});

describe('pkc_list_tags', () => {
  it('タグと件数を返す。「タグが無いノート」の組(空の値)は含めない。省いた組の数も言う', async () => {
    const { tool, calls } = setup();
    const out = json(await tool('pkc_list_tags').execute({}, SIGNAL));
    expect(out).toEqual({
      tags: [
        { name: '家事', count: 3 },
        { name: '仕事', count: 1 },
      ],
      omitted: 2,
    });
    expect(calls.gate).toEqual(['read']);
  });
});

describe('pkc_create_note', () => {
  it('🔴 `pkc.createEntry` と同じ関数を通る(検査済みの入力・出どころ・via)', async () => {
    const { tool, calls } = setup();
    const r = await tool('pkc_create_note').execute({ title: '  AI のメモ\n', body: '本文です' }, SIGNAL);
    expect(r.isError).toBeUndefined();
    expect(json(r)).toEqual({ id: 'lid-new', title: 'AI のメモ' });
    expect(calls.create).toEqual([[{ title: 'AI のメモ', body: '本文です' }, AGENT_ORIGIN_LABEL, 'origin']]);
    expect(calls.gate).toEqual(['write']);
  });

  it('題名を省くと本文の最初の行から作る(C-4 と同じ)', async () => {
    const { tool, calls } = setup();
    await tool('pkc_create_note').execute({ body: '# 見出しの題名\n\n中身' }, SIGNAL);
    expect((calls.create[0]![0] as { title: string }).title).toBe('見出しの題名');
  });

  it('🔴 検査は C-4 と同じ上限: 本文が MAX_BODY 超 / 題名は MAX_TITLE で切る', async () => {
    const { tool, calls } = setup();
    const over = await tool('pkc_create_note').execute({ body: 'a'.repeat(MAX_BODY + 1) }, SIGNAL);
    expect(over.isError).toBe(true);
    expect(calls.create).toEqual([]);
    expect(calls.gate, '断る入力で許可を聞いてはいけない').toEqual([]);
    await tool('pkc_create_note').execute({ title: 't'.repeat(MAX_TITLE + 50), body: 'x' }, SIGNAL);
    expect((calls.create[0]![0] as { title: string }).title).toHaveLength(MAX_TITLE);
  });

  it('body が文字列でなければ断る(省略もだめ ── 空のノートを黙って作らない)', async () => {
    const { tool, calls } = setup();
    for (const input of [{}, { body: 1 }, { title: 'x' }]) {
      expect((await tool('pkc_create_note').execute(input, SIGNAL)).isError).toBe(true);
    }
    expect(calls.create).toEqual([]);
  });

  it('createEntry が非同期でも待って id を返す', async () => {
    const { tool } = setup({ createEntry: async () => 'lid-async' });
    expect(json(await tool('pkc_create_note').execute({ body: 'x' }, SIGNAL)).id).toBe('lid-async');
  });
});

describe('🔴 許可が無ければ、何も読まず・何も作らず isError で返す', () => {
  const INPUTS: Record<string, Record<string, unknown>> = {
    pkc_search_notes: { query: '買う' },
    pkc_read_note: { id: 'a1' },
    pkc_list_tags: {},
    pkc_create_note: { body: 'x' },
    pkc_append_note: { id: 'a1', text: '続き' },
  };

  it.each(Object.keys(INPUTS))('%s', async (name) => {
    const { tool, calls } = setup({}, false);
    const r = await tool(name).execute(INPUTS[name]!, SIGNAL);
    expect(r.isError).toBe(true);
    expect(r.content).toEqual([{ type: 'text', text: AGENT_DENIED_TEXT }]);
    expect(calls.search).toEqual([]);
    expect(calls.bodies).toEqual([]);
    expect(calls.tags).toBe(0);
    expect(calls.create).toEqual([]);
    expect(calls.append).toEqual([]);
  });

  it('範囲: 読む 3 本は read、作るは write、書き足すは append で聞く(read だけ許しても書けない)', async () => {
    const { tool, calls } = setup({}, (s) => s === 'read');
    await tool('pkc_search_notes').execute({ query: 'x' }, SIGNAL);
    await tool('pkc_read_note').execute({ id: 'a1' }, SIGNAL);
    await tool('pkc_list_tags').execute({}, SIGNAL);
    const made = await tool('pkc_create_note').execute({ body: 'x' }, SIGNAL);
    const added = await tool('pkc_append_note').execute({ id: 'a1', text: 'x' }, SIGNAL);
    expect(calls.gate).toEqual(['read', 'read', 'read', 'write', 'append']);
    expect(made.isError).toBe(true);
    expect(added.isError).toBe(true);
    expect(calls.create).toEqual([]);
    expect(calls.append).toEqual([]);
  });
});

describe('spy: 門を呼び忘れる配線を許さない', () => {
  it('gate は execute のたびに 1 回呼ばれる(キャッシュしない ── 「今回だけ」を 2 回目も聞くため)', async () => {
    const gate = vi.fn(async () => true);
    const { tool } = setup({ gate });
    await tool('pkc_list_tags').execute({}, SIGNAL);
    await tool('pkc_list_tags').execute({}, SIGNAL);
    expect(gate).toHaveBeenCalledTimes(2);
  });
});

describe('🔴 許可のダイアログに「何を」を渡す', () => {
  it('探す: 探す語 / 読む: 題名 / タグ: 何も / 作る: 検査後の題名(省いたときは本文の 1 行目)', async () => {
    const { tool, calls } = setup();
    await tool('pkc_search_notes').execute({ query: '  買い物  ' }, SIGNAL);
    await tool('pkc_read_note').execute({ id: 'b2' }, SIGNAL);
    await tool('pkc_list_tags').execute({}, SIGNAL);
    await tool('pkc_create_note').execute({ body: '# 見出しの題名\n\n中身' }, SIGNAL);
    expect(calls.targets).toEqual([
      { action: 'search', query: '買い物' },
      { action: 'read', title: '会議メモ' },
      { action: 'tags' },
      { action: 'create', title: '見出しの題名' },
    ]);
  });

  it('🔴 AI が取り消せるよう、execute の signal を門へ渡す', async () => {
    const { tool, calls } = setup();
    const ac = new AbortController();
    await tool('pkc_list_tags').execute({}, { signal: ac.signal });
    await tool('pkc_search_notes').execute({ query: 'x' }, { signal: ac.signal });
    expect(calls.signals).toEqual([ac.signal, ac.signal]);
  });

  it('見取りに無い ID を読もうとしたときは、題名が無いので許可も聞かない(読めないノートの題名を出さない)', async () => {
    const { tool, calls } = setup();
    const r = await tool('pkc_read_note').execute({ id: 'sys-message' }, SIGNAL);
    expect(r.isError).toBe(true);
    expect(calls.targets).toEqual([]);
  });
});

describe('🔴 作れなかったとき成功を返さない', () => {
  it('createEntry が null を返したら isError(AI が「作った」と言わない)', async () => {
    const { tool } = setup({ createEntry: () => null });
    const r = await tool('pkc_create_note').execute({ body: 'x' }, SIGNAL);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toBe(AGENT_CREATE_FAILED_TEXT);
    expect(AGENT_CREATE_FAILED_TEXT).toBe('いま作れませんでした。PKC3 で編集中の可能性があります');
    // 非同期で null でも同じ
    const { tool: t2 } = setup({ createEntry: async () => null });
    expect((await t2('pkc_create_note').execute({ body: 'x' }, SIGNAL)).isError).toBe(true);
  });
});

describe('🔴 呼び出しの回数の上限(AI の道具は message-bridge を通らないので、ここで数える)', () => {
  it('1 分に MAX_PER_MINUTE 回まで。超えたら許可も聞かず断る。窓が明けたらまた通る', async () => {
    let t = 1_000_000;
    const { tool, calls } = setup({ now: () => t });
    expect(MAX_PER_MINUTE).toBe(120);
    for (let i = 0; i < MAX_PER_MINUTE; i += 1) {
      const r = await tool('pkc_list_tags').execute({}, SIGNAL);
      expect(r.isError, `${String(i + 1)} 回目で断られた`).toBeUndefined();
    }
    expect(calls.gate).toHaveLength(MAX_PER_MINUTE);
    const over = await tool('pkc_list_tags').execute({}, SIGNAL);
    expect(over.isError).toBe(true);
    expect(over.content[0]!.text).toBe(AGENT_RATE_LIMIT_TEXT);
    expect(AGENT_RATE_LIMIT_TEXT).toBe('呼び出しが多すぎます。1 分ほど待ってください');
    expect(calls.gate, '上限を超えた呼び出しで許可を聞いた').toHaveLength(MAX_PER_MINUTE);
    // 4 本で 1 つの窓を数える
    const other = await tool('pkc_search_notes').execute({ query: 'x' }, SIGNAL);
    expect(other.content[0]!.text).toBe(AGENT_RATE_LIMIT_TEXT);
    // 59 秒ではまだ、60 秒で明ける
    t += 59_000;
    expect((await tool('pkc_list_tags').execute({}, SIGNAL)).isError).toBe(true);
    t += 1_000;
    expect((await tool('pkc_list_tags').execute({}, SIGNAL)).isError).toBeUndefined();
  });

  it('入力が間違っている呼び出しも数える(暴走した AI が空の呼び出しで回数を逃れない)', async () => {
    const { tool } = setup({ now: () => 5 });
    for (let i = 0; i < MAX_PER_MINUTE; i += 1) await tool('pkc_search_notes').execute({}, SIGNAL);
    const r = await tool('pkc_list_tags').execute({}, SIGNAL);
    expect(r.content[0]!.text).toBe(AGENT_RATE_LIMIT_TEXT);
  });
});

describe('画面・マニュアルの字が実装と食い違わない', () => {
  const manual = readFileSync('docs/manual.md', 'utf8');
  it('マニュアルの回数の上限は MAX_PER_MINUTE と同じ数', () => {
    expect(manual).toContain(`1 分に ${String(MAX_PER_MINUTE)} 回まで`);
  });
  it('🔴 フラグ agent.webmcp は退役し、設定へ昇格した(#2119 ── flag に戻さない)', () => {
    expect(findFlag('agent.webmcp')).toBeNull();
  });
  it('マニュアルはメインのタブだけで使えること・前面にしておくことを 1 行ずつ言う', () => {
    expect(manual).toContain('使えるのはメインのタブだけ');
    expect(manual).toContain('PKC3 のタブを手前に出しておいてください');
    expect(manual).toContain('最初にフォーカスが当たっているのもこのボタンです');
  });
});

describe('pkc_append_note(#1407 段④)', () => {
  it('🔴 見取りの在る ID へ、渡された字をそのまま書き足し、id と題名を返す', async () => {
    const { tool, calls } = setup();
    const r = await tool('pkc_append_note').execute({ id: 'b2', text: '## 追加\n\n決まったこと' }, SIGNAL);
    expect(r.isError).toBeUndefined();
    expect(json(r)).toEqual({ id: 'b2', title: '会議メモ' });
    expect(calls.append).toEqual([['b2', '## 追加\n\n決まったこと', null]]);
    expect(calls.targets).toEqual([{ action: 'append', title: '会議メモ' }]);
  });

  it('🔴 見取りに無い ID(system 領域・存在しない)へは書かせない。許可も聞かない', async () => {
    const { tool, calls } = setup();
    const r = await tool('pkc_append_note').execute({ id: 'sys-message', text: 'x' }, SIGNAL);
    expect(r.isError).toBe(true);
    expect(calls.targets).toEqual([]);
    expect(calls.append).toEqual([]);
  });

  it('入力が間違っていれば、許可を聞く前に断る(id 空 / text 空・空白だけ・文字列でない / 上限超え)', async () => {
    const { tool, calls } = setup();
    for (const input of [
      { id: '', text: 'x' },
      { id: 'a1' },
      { id: 'a1', text: '   \n ' },
      { id: 'a1', text: 3 },
      { id: 'a1', text: 'a'.repeat(MAX_BODY + 1) },
    ]) {
      expect((await tool('pkc_append_note').execute(input, SIGNAL)).isError, JSON.stringify(input).slice(0, 40)).toBe(true);
    }
    expect(calls.targets).toEqual([]);
    expect(calls.append).toEqual([]);
    // 上限ちょうどは通る
    expect((await tool('pkc_append_note').execute({ id: 'a1', text: 'a'.repeat(MAX_BODY) }, SIGNAL)).isError).toBeUndefined();
  });

  it('🔴 書けなかったときに成功を返さない ── 断られた理由 / 保存の失敗 / 着いたか分からない', async () => {
    const refused = setup({ append: async () => ({ ok: false, reason: 'refused', error: '編集中のノートには追記できません' }) });
    const r1 = await refused.tool('pkc_append_note').execute({ id: 'a1', text: 'x' }, SIGNAL);
    expect(r1.isError).toBe(true);
    expect(r1.content[0]!.text).toBe('編集中のノートには追記できません');

    const silent = setup({ append: async () => ({ ok: false, reason: 'failed', error: null }) });
    const r2 = await silent.tool('pkc_append_note').execute({ id: 'a1', text: 'x' }, SIGNAL);
    expect(r2.isError).toBe(true);
    expect(r2.content[0]!.text).toBe(AGENT_APPEND_FAILED_TEXT);

    const lost = setup({ append: async () => ({ ok: false, reason: 'timeout', error: null }) });
    const r3 = await lost.tool('pkc_append_note').execute({ id: 'a1', text: 'x' }, SIGNAL);
    expect(r3.isError).toBe(true);
    // ⚠ 「書けなかった」とは言い切らず、もう一度送らせない(二重に足さない)
    expect(r3.content[0]!.text).toBe(AGENT_APPEND_TIMEOUT_TEXT);
    expect(AGENT_APPEND_TIMEOUT_TEXT).toContain('もう一度送らず');
  });
});

describe('pkc_append_note ── 追記欄と同じ門(#1407 段④ レビュー)', () => {
  it('🔴 添付・フォルダ・todo には書き足さない(許可も聞かない)。断り文はどれなら書けるかを言う', async () => {
    for (const id of ['att', 'dir', 'todo']) {
      const { tool, calls } = setup();
      const r = await tool('pkc_append_note').execute({ id, text: 'x' }, SIGNAL);
      expect(r.isError, id).toBe(true);
      expect(r.content[0]!.text, id).toContain('ノートとログ');
      expect(calls.targets, `${id}: 書けないのに許可を聞いた`).toEqual([]);
      expect(calls.append, `${id}: 書けない種類へ書き足した`).toEqual([]);
    }
  });

  it('🔴 ログには日時の節の見出しを付けて足す(付けないと前の節に溶け込む)。ノートには付けない', async () => {
    const t = Date.UTC(2026, 9, 10, 3, 4, 5);
    const { tool, calls } = setup({ now: () => t });
    await tool('pkc_append_note').execute({ id: 'log', text: '終えた' }, SIGNAL);
    await tool('pkc_append_note').execute({ id: 'a1', text: '続き' }, SIGNAL);
    expect(calls.append[0]![0]).toBe('log');
    expect(calls.append[0]![2], 'ログに見出しが付いていない').toMatch(/^## \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u);
    expect(calls.append[1]![2], 'ノートに見出しを勝手に足した').toBeNull();
  });

  it('改行は LF にそろえ、NUL は落とす(追記欄の入力欄がしていることを AI の字にも)', async () => {
    const { tool, calls } = setup();
    await tool('pkc_append_note').execute({ id: 'a1', text: '一\r\n二\r三\u0000四' }, SIGNAL);
    expect(calls.append[0]![1]).toBe('一\n二\n三四');
  });

  it.each([
    'pkc_search_notes',
    'pkc_read_note',
    'pkc_list_tags',
    'pkc_create_note',
    'pkc_append_note',
    'pkc_inspect_note',
    'pkc_read_note_data',
  ])(
    '%s も 1 分の回数の上限で断る(書く道具も逃れない)',
    async (name) => {
      const { tool, calls } = setup({ now: () => 7 });
      for (let i = 0; i < MAX_PER_MINUTE; i += 1) await tool('pkc_list_tags').execute({}, SIGNAL);
      const before = calls.targets.length;
      const input: Record<string, unknown> = {
        pkc_search_notes: { query: 'x' },
        pkc_read_note: { id: 'a1' },
        pkc_list_tags: {},
        pkc_create_note: { body: 'x' },
        pkc_append_note: { id: 'a1', text: 'x' },
        pkc_inspect_note: { lid: 'a1' },
        pkc_read_note_data: { lid: 'a1', kind: 'chart' },
      }[name]!;
      const r = await tool(name).execute(input, SIGNAL);
      expect(r.content[0]!.text).toBe(AGENT_RATE_LIMIT_TEXT);
      expect(calls.targets.length, '上限を超えたのに許可を聞いた').toBe(before);
      expect(calls.append).toEqual([]);
      expect(calls.create).toEqual([]);
    },
  );
});


describe('🔴 A5: 書き足しの断りは AI に言い、user の画面のエラーには出さない', () => {
  it('ノートが無い(削除済み)/ user が編集中、は dispatch せず、AI へ別々の字で返す', async () => {
    const gone = setup({ appendCheck: () => 'gone' });
    const r1 = await gone.tool('pkc_append_note').execute({ id: 'a1', text: 'x' }, SIGNAL);
    expect(r1.isError).toBe(true);
    expect(r1.content[0]!.text).toContain('見つかりません');
    expect(r1.content[0]!.text, '消えたノートに「編集中」と言った').not.toContain('編集中');
    expect(gone.calls.append, '断る回なのに dispatch した(user の画面にエラーが出る)').toEqual([]);

    const busy = setup({ appendCheck: () => 'busy' });
    const r2 = await busy.tool('pkc_append_note').execute({ id: 'a1', text: 'x' }, SIGNAL);
    expect(r2.isError).toBe(true);
    expect(r2.content[0]!.text).toBe(AGENT_APPEND_BUSY_TEXT);
    expect(busy.calls.append).toEqual([]);

    // 対照群: 'ok' なら書く
    const ok = setup({ appendCheck: () => 'ok' });
    expect((await ok.tool('pkc_append_note').execute({ id: 'a1', text: 'x' }, SIGNAL)).isError).toBeUndefined();
    expect(ok.calls.append.length).toBe(1);
  });
});

describe('🔴 依頼 362: 書き足したら、作ったときと同じ形で画面に知らせる', () => {
  it('通ったら「(相手)がノート『題名』に書き足しました」+ 開く先(書いたノート)で知らせる', async () => {
    const { tool, calls } = setup();
    const r = await tool('pkc_append_note').execute({ id: 'a1', text: '続き' }, SIGNAL);
    expect(r.isError).toBeUndefined();
    expect(calls.notified).toEqual([[`${AGENT_ORIGIN_LABEL} がノート『買い物』に書き足しました`, 'a1']]);
  });

  it('組み込み先のページの AI は、その origin を名指しする', async () => {
    const { tool, calls } = setup({ from: 'https://x.test' });
    await tool('pkc_append_note').execute({ id: 'a1', text: '続き' }, SIGNAL);
    expect(calls.notified).toEqual([['https://x.test の AI がノート『買い物』に書き足しました', 'a1']]);
  });

  it('⚠ 対照群: 断られた回・書けなかった回・時間切れの回は知らせない(書いていないのに「書き足しました」と言わない)', async () => {
    for (const over of [
      { appendCheck: () => 'busy' as const },
      { appendCheck: () => 'gone' as const },
      { append: async () => ({ ok: false, reason: 'failed', error: null }) as AppendOutcome },
      { append: async () => ({ ok: false, reason: 'timeout', error: null }) as AppendOutcome },
    ]) {
      const { tool, calls } = setup(over);
      await tool('pkc_append_note').execute({ id: 'a1', text: '続き' }, SIGNAL);
      expect(calls.notified).toEqual([]);
    }
    const denied = setup({}, false);
    await denied.tool('pkc_append_note').execute({ id: 'a1', text: '続き' }, SIGNAL);
    expect(denied.calls.notified).toEqual([]);
  });
});

describe('🔴 依頼 365: ノートを読むとき、続きの位置(offset)を指定して読める', () => {
  const LONG = 'あ'.repeat(MAX_BODY) + 'い'.repeat(MAX_BODY) + 'うえお';
  const withLong = (): ReturnType<typeof setup> =>
    setup({ bodies: async (ids) => new Map(ids.map((id) => [id, LONG] as const)) });

  it('1 回に返すのは MAX_BODY 字まで。切ったら nextOffset を返し、それを渡すと続きが読める(全部つなぐと原文と一致)', async () => {
    const { tool } = withLong();
    const first = json(await tool('pkc_read_note').execute({ id: 'a1' }, SIGNAL));
    expect(first.body).toHaveLength(MAX_BODY);
    expect(first.bodyTruncated).toBe(true);
    expect(first.nextOffset).toBe(MAX_BODY);
    expect(first.totalLength).toBe(LONG.length);
    const second = json(await tool('pkc_read_note').execute({ id: 'a1', offset: first.nextOffset }, SIGNAL));
    expect(second.body).toHaveLength(MAX_BODY);
    expect(second.offset).toBe(MAX_BODY);
    expect(second.nextOffset).toBe(MAX_BODY * 2);
    const third = json(await tool('pkc_read_note').execute({ id: 'a1', offset: second.nextOffset }, SIGNAL));
    expect(third.body).toBe('うえお');
    // 最後の回は切っていない(続きは無い)
    expect(third).not.toHaveProperty('bodyTruncated');
    expect(third).not.toHaveProperty('nextOffset');
    expect(first.body + second.body + third.body).toBe(LONG);
  });

  it('⚠ 対照群: offset を省いた短いノートは、いままでの形のまま(位置の欄を足さない)', async () => {
    const { tool } = setup();
    const n = json(await tool('pkc_read_note').execute({ id: 'a1' }, SIGNAL));
    expect(n.body).toBe(NOTES.a1!.body);
    for (const k of ['bodyTruncated', 'nextOffset', 'offset', 'totalLength']) expect(n).not.toHaveProperty(k);
  });

  it('対(サロゲートペア)の途中で切らない ── 続きの先頭も壊れない', async () => {
    const pair = '\u{20BB7}'; // 𠮷(UTF-16 で 2 単位)
    const body = 'a'.repeat(MAX_BODY - 1) + pair + 'b';
    const { tool } = setup({ bodies: async (ids) => new Map(ids.map((id) => [id, body] as const)) });
    const first = json(await tool('pkc_read_note').execute({ id: 'a1' }, SIGNAL));
    expect(first.body).toBe('a'.repeat(MAX_BODY - 1));
    expect(first.nextOffset).toBe(MAX_BODY - 1);
    const second = json(await tool('pkc_read_note').execute({ id: 'a1', offset: first.nextOffset }, SIGNAL));
    expect(second.body).toBe(pair + 'b');
  });

  it('不正な offset(負・小数・文字・範囲外)は断る。許可は聞かない(位置の誤りは入力の誤り)', async () => {
    for (const offset of [-1, 1.5, 'x', LONG.length, LONG.length + 10]) {
      const { tool, calls } = withLong();
      const r = await tool('pkc_read_note').execute({ id: 'a1', offset }, SIGNAL);
      expect(r.isError, String(offset)).toBe(true);
      if (typeof offset === 'number' && Number.isInteger(offset) && offset >= LONG.length) {
        // 範囲外は許可を聞いたあとの断り(本文を返さない)
        expect(r.content[0]!.text).toContain('本文はここまで');
      } else {
        expect(calls.targets, String(offset)).toEqual([]);
      }
    }
  });

  it('入力の形に offset が載っている(AI が知らないと使えない)', () => {
    const { tool } = setup();
    const props = tool('pkc_read_note').inputSchema.properties as Record<string, unknown>;
    expect(props).toHaveProperty('offset');
    expect(tool('pkc_read_note').description).toContain('nextOffset');
  });
});

describe('🔴 #2119 pkc_inspect_note / pkc_read_note_data(構造とデータを読む道具)', () => {
  type Eval = NonNullable<AgentToolDeps['dataflow']>;
  /** 評価の偽物: 呼ばれた名前と上限を控え、上限の行数 + 続きありを返す。 */
  function fakeEval(calls: Array<[string, number]>, fail?: string): Eval {
    return async (_body, name, limits) => {
      calls.push([name, limits.maxRows]);
      if (fail !== undefined) return { ok: false, error: fail, deps: [] };
      return {
        ok: true,
        target: name,
        targetKind: 'view',
        deps: ['売上'],
        hash: 'h',
        cached: false,
        answer: {
          columns: ['月', '合計'],
          rows: Array.from({ length: limits.maxRows }, (_, i) => [i + 1, (i + 1) * 10]),
          columnTypes: ['INTEGER', 'INTEGER'],
          truncated: true,
          ms: 1,
        },
      };
    };
  }

  it('pkc_inspect_note は見出し木・ブロック構成・データフローを返し、read の範囲で許可を聞く', async () => {
    const { tool, calls } = setup();
    const r = await tool('pkc_inspect_note').execute({ lid: 'df' }, SIGNAL);
    expect(r.isError).toBeUndefined();
    const j = json(r);
    expect(calls.gate).toEqual(['read']);
    expect(calls.targets[0]).toMatchObject({ action: 'read', title: '売上の記録' });
    expect(j.headings).toEqual([{ level: 1, text: '売上', line: 1 }]);
    expect(j.blocks.chart.count).toBe(4);
    expect(j.dataflow.datasets.map((d: { name: string }) => d.name)).toEqual(['売上']);
    expect(j.dataflow.views.map((v: { name: string }) => v.name)).toEqual(['月別', '輪a', '輪b', '迷子']);
    expect(j.dataflow.charts[0]).toMatchObject({ index: 0, source: 'view:月別' });
    expect(j.dataflow.problems.length).toBeGreaterThan(0);
    // ⚠ 本文そのものは返さない(全文は pkc_read_note の役目)
    expect(r.content[0]!.text).not.toContain('300,3000');
  });

  it('🔴 断られたら構造も返さない / 見取りに無い ID(system 領域)は許可を聞く前に断る', async () => {
    const denied = setup({}, false);
    const r = await denied.tool('pkc_inspect_note').execute({ lid: 'df' }, SIGNAL);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toBe(AGENT_DENIED_TEXT);
    expect(denied.calls.bodies, '断られたのに本文を読んだ').toEqual([]);
    const sys = setup();
    const r2 = await sys.tool('pkc_inspect_note').execute({ lid: 'system-msg' }, SIGNAL);
    expect(json(r2).error.code).toBe('not-found');
    expect(sys.calls.gate).toEqual([]);
    const bad = await sys.tool('pkc_inspect_note').execute({}, SIGNAL);
    expect(json(bad).error.code).toBe('bad-input');
  });

  it('dataset: 本文の表は評価せずに列と行で返す。数の列は数。既定 200 行で切り、切ったと言う', async () => {
    const evals: Array<[string, number]> = [];
    const { tool } = setup({ dataflow: fakeEval(evals) });
    const r = await tool('pkc_read_note_data').execute({ lid: 'df', kind: 'dataset', name: '売上' }, SIGNAL);
    const j = json(r);
    expect(evals, '本文の表なのに評価した(SQLite を起動した)').toEqual([]);
    expect(j).toMatchObject({ kind: 'dataset', name: '売上', columns: ['月', '金額'], types: ['REAL', 'REAL'] });
    expect(j.rows[0]).toEqual([1, 10]);
    expect(j).toMatchObject({ truncated: true, totalRows: 300, returnedRows: 200 });
    expect(j.rows).toHaveLength(200);
    // 上限の 500 まで頼める。超えた数は 500 に丸める
    const all = json(await tool('pkc_read_note_data').execute({ lid: 'df', kind: 'dataset', name: '売上', maxRows: 9999 }, SIGNAL));
    expect(all).toMatchObject({ truncated: false, totalRows: 300, returnedRows: 300 });
    expect(all).not.toHaveProperty('truncatedReason');
  });

  it('view: ノートに定義済みの名前だけを評価し、行数の上限を評価へ渡す。続きがあれば truncated', async () => {
    const evals: Array<[string, number]> = [];
    const { tool } = setup({ dataflow: fakeEval(evals) });
    const j = json(await tool('pkc_read_note_data').execute({ lid: 'df', kind: 'view', name: '月別', maxRows: 50 }, SIGNAL));
    expect(evals).toEqual([['月別', 50]]);
    expect(j).toMatchObject({ kind: 'view', name: '月別', columns: ['月', '合計'], truncated: true, returnedRows: 50, totalRows: null });
    expect(j.truncatedReason).toContain('行数の上限');
    // 🔴 上限(500)を超える数を頼まれても、評価へ渡すのは 500 まで
    const big = json(await tool('pkc_read_note_data').execute({ lid: 'df', kind: 'view', name: '月別', maxRows: 9999 }, SIGNAL));
    expect(evals[1]).toEqual(['月別', DATA_MAX_ROWS]);
    expect(big.returnedRows).toBe(DATA_MAX_ROWS);
  });

  it('🔴 任意の SQL は受けない(sql / query の欄・名前の欄の SQL)── 許可も聞かず評価もしない', async () => {
    const evals: Array<[string, number]> = [];
    const { tool, calls } = setup({ dataflow: fakeEval(evals) });
    for (const input of [
      { lid: 'df', kind: 'view', sql: 'SELECT * FROM 売上' },
      { lid: 'df', kind: 'view', name: '月別', query: 'DROP TABLE x' },
      { lid: 'df', kind: 'view', name: 'SELECT * FROM 売上' },
    ]) {
      const r = await tool('pkc_read_note_data').execute(input, SIGNAL);
      expect(r.isError).toBe(true);
      expect(json(r).error.code).toBe('sql-not-accepted');
    }
    expect(evals).toEqual([]);
    expect(calls.gate).toEqual([]);
    // スキーマも任意の欄を許さない
    expect(tool('pkc_read_note_data').inputSchema).toMatchObject({ additionalProperties: false });
    expect(Object.keys(tool('pkc_read_note_data').inputSchema.properties as object)).not.toContain('sql');
  });

  it('未定義の名前・種類の取り違え・循環・見つからない参照は、印つきの JSON で断る(評価しない)', async () => {
    const evals: Array<[string, number]> = [];
    const { tool } = setup({ dataflow: fakeEval(evals) });
    const code = async (input: Record<string, unknown>): Promise<string> =>
      json(await tool('pkc_read_note_data').execute({ lid: 'df', ...input }, SIGNAL)).error.code;
    expect(await code({ kind: 'view', name: '無い' })).toBe('unknown-name');
    expect(await code({ kind: 'view', name: '売上' })).toBe('not-view');
    expect(await code({ kind: 'dataset', name: '月別' })).toBe('not-dataset');
    expect(await code({ kind: 'view', name: '輪a' })).toBe('cycle');
    expect(await code({ kind: 'view', name: '迷子' })).toBe('missing-ref');
    expect(await code({ kind: 'view' })).toBe('bad-input');
    expect(await code({ kind: 'table', name: '売上' })).toBe('bad-input');
    expect(await code({ kind: 'view', name: '月別', maxRows: 0 })).toBe('bad-input');
    expect(evals, '断る回なのに評価した').toEqual([]);
    const msg = json(await tool('pkc_read_note_data').execute({ lid: 'df', kind: 'view', name: '無い' }, SIGNAL));
    expect(msg.error.message).toContain('売上');
  });

  it('評価の失敗・添付が読めないときは、その理由を印つきで返す', async () => {
    const failing = setup({ dataflow: fakeEval([], 'ビュー「月別」: no such column: x') });
    const r = json(await failing.tool('pkc_read_note_data').execute({ lid: 'df', kind: 'view', name: '月別' }, SIGNAL));
    expect(r.error).toEqual({ code: 'eval-failed', message: 'ビュー「月別」: no such column: x' });
    const asset = setup({ dataflow: fakeEval([], '添付「気温」(ast-1)が見つかりません') });
    const a = json(await asset.tool('pkc_read_note_data').execute({ lid: 'ad', kind: 'dataset', name: '気温' }, SIGNAL));
    expect(a.error.code).toBe('asset-unreadable');
  });

  it('chart: 参照先のビューの元データ・インラインのデータ・添付・壊れた仕様・番号の外', async () => {
    const evals: Array<[string, number]> = [];
    const { tool } = setup({ dataflow: fakeEval(evals) });
    const read = async (chartIndex?: number) =>
      tool('pkc_read_note_data').execute({ lid: 'df', kind: 'chart', ...(chartIndex === undefined ? {} : { chartIndex }) }, SIGNAL);
    const c0 = json(await read());
    expect(c0).toMatchObject({ kind: 'chart', index: 0, title: '月別', type: 'bar', source: 'view:月別' });
    expect(c0.spec).toMatchObject({ source: 'view:月別' });
    expect(c0.data).toMatchObject({ columns: ['月', '合計'], truncated: true, returnedRows: 200 });
    expect(evals).toEqual([['月別', 200]]);
    const c1 = json(await read(1));
    expect(c1).toMatchObject({ source: null, truncated: false, data: { labels: ['a', 'b'] } });
    expect(c1.spec).not.toHaveProperty('data');
    expect(json(await read(2)).error.code).toBe('asset-unreadable');
    expect(json(await read(3)).error.code).toBe('chart-spec-invalid');
    const out = json(await read(4));
    expect(out.error.code).toBe('chart-not-found');
    expect(out.error.message).toContain('0〜3');
  });

  it('🔴 断られたらデータを返さない・評価もしない', async () => {
    const evals: Array<[string, number]> = [];
    const { tool, calls } = setup({ dataflow: fakeEval(evals) }, false);
    const r = await tool('pkc_read_note_data').execute({ lid: 'df', kind: 'view', name: '月別' }, SIGNAL);
    expect(r.content[0]!.text).toBe(AGENT_DENIED_TEXT);
    expect(calls.gate).toEqual(['read']);
    expect(evals).toEqual([]);
    expect(calls.bodies).toEqual([]);
  });

  it('字数の上限で切ったときも truncated と理由を言う', () => {
    const rows = Array.from({ length: 300 }, () => ['x'.repeat(1000)]);
    const j = clipDataRows(['c'], rows, DATA_MAX_ROWS, false, 300);
    expect(j.truncated).toBe(true);
    expect(j.returnedRows as number).toBeLessThan(300);
    expect(j.returnedRows as number).toBeGreaterThan(0);
    expect(String(j.truncatedReason)).toContain('字数の上限');
    expect(JSON.stringify(j.rows).length).toBeLessThanOrEqual(DATA_MAX_CHARS);
  });

  it('🔴 既定の評価口は既存の evaluateNoteDataflowTarget(使い捨ての評価・本文のビューの SQL だけを走らせる)', async () => {
    const seen: DataflowEvalRequest[] = [];
    setDataflowRunner(async (req) => {
      seen.push(req);
      return { columns: ['月', '合計'], rows: [[1, 10]], columnTypes: ['INTEGER', 'INTEGER'], truncated: false, ms: 1 };
    });
    try {
      const { tool } = setup();
      const j = json(await tool('pkc_read_note_data').execute({ lid: 'df', kind: 'view', name: '月別', maxRows: 30 }, SIGNAL));
      expect(j).toMatchObject({ rows: [[1, 10]], truncated: false, totalRows: 1, returnedRows: 1 });
      expect(seen).toHaveLength(1);
      expect(JSON.stringify(seen[0])).toContain('sum(金額)');
      expect(seen[0]!.limits.maxRows).toBe(30);
      expect(seen[0]!.limits.maxMs).toBe(DATAFLOW_VIEW_LIMITS.maxMs);
    } finally {
      setDataflowRunner(null);
    }
  });
});

describe('🔴 #2119: 設定がオフなら、登録が残っていても道具は何もしない(取り消しの二重の守り)', () => {
  it.each([
    ['pkc_search_notes', { query: 'x' }],
    ['pkc_read_note', { id: 'a1' }],
    ['pkc_list_tags', {}],
    ['pkc_create_note', { body: 'x' }],
    ['pkc_append_note', { id: 'a1', text: 'x' }],
    ['pkc_inspect_note', { lid: 'df' }],
    ['pkc_read_note_data', { lid: 'df', kind: 'view', name: '月別' }],
  ] as const)('%s', async (name, input) => {
    let on = false;
    const evals: unknown[] = [];
    const { tool, calls } = setup({
      enabled: () => on,
      dataflow: async () => {
        evals.push(1);
        return { ok: false, error: 'x', deps: [] };
      },
    });
    const r = await tool(name).execute(input, SIGNAL);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toBe(AGENT_DISABLED_TEXT);
    expect(calls.targets, 'オフなのに許可を聞いた').toEqual([]);
    expect(calls.bodies, 'オフなのに本文を読んだ').toEqual([]);
    expect(calls.create).toEqual([]);
    expect(calls.append).toEqual([]);
    expect(evals).toEqual([]);
    // 対照群: オンに戻せば通る(断りの字ではなくなる)
    on = true;
    const r2 = await tool(name).execute(input, SIGNAL);
    expect(r2.content[0]!.text).not.toBe(AGENT_DISABLED_TEXT);
  });
});

describe('pkc_inspect_note の SQL の上限', () => {
  it('長いビューの SQL は切って sqlTruncated と言う', async () => {
    const long = `SELECT ${'1 + '.repeat(INSPECT_MAX_SQL)}1 AS x`;
    NOTES.long = { title: '長い', archetype: 'text', updatedAt: null, body: ['```sql view=長い', long, '```'].join('\n') };
    try {
      const { tool } = setup();
      const j = json(await tool('pkc_inspect_note').execute({ lid: 'long' }, SIGNAL));
      const v = j.dataflow.views[0];
      expect(v.sql).toHaveLength(INSPECT_MAX_SQL);
      expect(v.sqlTruncated).toBe(true);
    } finally {
      delete NOTES.long;
    }
  });
});
