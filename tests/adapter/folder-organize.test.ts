/** @vitest-environment happy-dom */
/**
 * 🔴 **フォルダ整理**(2026-08-05、user 報告「フォルダ整理のための導線がない」)。
 *
 * 直す前は、フォルダは**作れるのに中身を入れる手段が無かった** ── UI どころか
 * action・reducer・effect のどこにも relation を編集する経路が存在せず、
 * フォルダは永久に空だった(取り込んだデータの階層を眺めるだけ)。
 *
 * ⚠ **全 test 緑のまま壊れていた**。既存の `filer-view.test.ts` は
 * 「与えた relations が正しく描かれるか」しか見ておらず、**relations を作る側**は
 * 誰も見ていなかった。ここでは「画面の操作 → state → 永続化要求」まで通す。
 */
import { stubStamps } from '../helpers/store-stamps';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntryMeta, Relation } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import { initialState, reduce, type AppState } from '../../src/adapter/state/app-state';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { BrowseRouter } from '../../src/adapter/ui/render/browse';
import { bindActions, SMART_CREATED_NOTE } from '../../src/adapter/ui/actions/binder';
import { stubRevisionOps } from '../helpers/revision-stub';
import { openDialog } from './dialog-helper';
import { getStructuralChildren, getRootEntries } from '../../src/features/relation/tree';

function meta(lid: string, order: number, archetype = 'text'): EntryMeta {
  return {
    lid,
    title: 't-' + lid,
    archetype,
    createdAt: null,
    updatedAt: null,
    entryOrder: order,
    status: null,
    date: null,
    archived: false,
    bodyChars: null,
  };
}

const rel = (id: string, from: string, to: string, kind = 'structural'): Relation => ({
  id,
  fromLid: from,
  toLid: to,
  kind,
  createdAt: null,
  updatedAt: null,
});

async function tick(ms = 10): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

// ── reducer を素で回す(見たいのは state と events)
function run(
  state: AppState,
  actions: Parameters<typeof reduce>[1][],
): { state: AppState; events: Parameters<typeof reduce>[1][] extends never ? never : unknown[] } {
  let s = state;
  let events: unknown[] = [];
  for (const a of actions) {
    const r = reduce(s, a);
    s = r.state;
    events = r.events;
  }
  return { state: s, events };
}

const booted = (
  metas: EntryMeta[],
  relations: Relation[],
): Parameters<typeof reduce>[1] => ({
  type: 'SYS_BOOTED',
  cid: 'c1',
  metas,
  relations,
});

const READY = (metas: EntryMeta[], relations: Relation[]): AppState =>
  run(initialState, [booted(metas, relations)]).state;

describe('居場所を変える(reducer)', () => {
  const METAS = [meta('f1', 1, 'folder'), meta('f2', 2, 'folder'), meta('n1', 3)];

  it('🔴 フォルダへ入れる ── 一覧がその場で変わり、永続化を要求する', () => {
    const before = READY(METAS, []);
    expect(getRootEntries(before.entryMetas, before.relations).map((m) => m.lid)).toEqual([
      'f1',
      'f2',
      'n1',
    ]);
    const r = reduce(before, {
      type: 'SET_ENTRY_PARENT',
      lid: 'n1',
      parentLid: 'f1',
      relationId: 'rel-1',
    });
    // ① 画面(= state.relations の純関数)がその場で動く
    expect(
      getStructuralChildren('f1', r.state.entryMetas, r.state.relations).map((m) => m.lid),
    ).toEqual(['n1']);
    expect(getRootEntries(r.state.entryMetas, r.state.relations).map((m) => m.lid)).toEqual([
      'f1',
      'f2',
    ]);
    // ② disk へも要求が出る(楽観更新だけで終わらない)
    expect(r.events).toEqual([
      { type: 'REQUEST_SET_PARENT', lid: 'n1', parentLid: 'f1', relationId: 'rel-1' },
    ]);
  });

  it('🔴 別のフォルダへ移すと、前の辺は残らない(2 か所に見えない)', () => {
    const s0 = READY(METAS, [rel('r0', 'f1', 'n1')]);
    const r = reduce(s0, {
      type: 'SET_ENTRY_PARENT',
      lid: 'n1',
      parentLid: 'f2',
      relationId: 'rel-2',
    });
    expect(r.state.relations.filter((x) => x.toLid === 'n1')).toHaveLength(1);
    expect(getStructuralChildren('f1', r.state.entryMetas, r.state.relations)).toEqual([]);
    expect(
      getStructuralChildren('f2', r.state.entryMetas, r.state.relations).map((m) => m.lid),
    ).toEqual(['n1']);
  });

  it('ルートへ出す(parentLid = null)', () => {
    const s0 = READY(METAS, [rel('r0', 'f1', 'n1')]);
    const r = reduce(s0, {
      type: 'SET_ENTRY_PARENT',
      lid: 'n1',
      parentLid: null,
      relationId: 'rel-3',
    });
    expect(r.state.relations).toHaveLength(0);
    // 🔴 移す前の居場所を載せる(書けなかったときに画面を戻すため ── 台帳 #1852 N1 / 依頼 115-4 A)
    expect(r.events).toEqual([
      {
        type: 'REQUEST_SET_PARENT',
        lid: 'n1',
        parentLid: null,
        relationId: 'rel-3',
        previous: [rel('r0', 'f1', 'n1')],
      },
    ]);
  });

  it('🔴 structural 以外の辺は巻き添えにしない(別の情報が黙って消える)', () => {
    const s0 = READY(METAS, [rel('r0', 'f1', 'n1'), rel('s0', 'f2', 'n1', 'semantic')]);
    const r = reduce(s0, {
      type: 'SET_ENTRY_PARENT',
      lid: 'n1',
      parentLid: null,
      relationId: 'rel-4',
    });
    expect(r.state.relations.map((x) => x.id)).toEqual(['s0']);
  });

  it('🔴 自分の子孫の中へは入れない(輪ができて枝ごと見えなくなる)', () => {
    const metas = [meta('a', 1, 'folder'), meta('b', 2, 'folder'), meta('c', 3, 'folder')];
    const s0 = READY(metas, [rel('r1', 'a', 'b'), rel('r2', 'b', 'c')]);
    // a を孫の c の下へ = 輪
    const r = reduce(s0, {
      type: 'SET_ENTRY_PARENT',
      lid: 'a',
      parentLid: 'c',
      relationId: 'x',
    });
    expect(r.state).toBe(s0);
    expect(r.events).toEqual([]);
  });

  it('自分自身 / folder でない先 / 居ない先は断る', () => {
    const s0 = READY(METAS, []);
    for (const parentLid of ['f1', 'n1', 'no-such']) {
      const r = reduce(s0, {
        type: 'SET_ENTRY_PARENT',
        lid: parentLid === 'f1' ? 'f1' : 'f2',
        parentLid,
        relationId: 'x',
      });
      expect(r.events).toEqual([]);
      expect(r.state).toBe(s0);
    }
  });

  it('同じ親へ落としても書かない(無駄な書込を出さない)', () => {
    const s0 = READY(METAS, [rel('r0', 'f1', 'n1')]);
    const r = reduce(s0, {
      type: 'SET_ENTRY_PARENT',
      lid: 'n1',
      parentLid: 'f1',
      relationId: 'rel-new',
    });
    // ⚠ 実装は「落として張る」ので id は変わる ── 変わらないのは**居場所**。
    //    それでも辺は 1 本のままで、f1 の子であり続ける
    expect(
      getStructuralChildren('f1', r.state.entryMetas, r.state.relations).map((m) => m.lid),
    ).toEqual(['n1']);
    expect(r.state.relations).toHaveLength(1);
  });

  it('ルートに居るものを更にルートへ出しても、何も起きない', () => {
    const s0 = READY(METAS, []);
    const r = reduce(s0, {
      type: 'SET_ENTRY_PARENT',
      lid: 'n1',
      parentLid: null,
      relationId: 'x',
    });
    expect(r.state).toBe(s0);
    expect(r.events).toEqual([]);
  });

  it('編集中は動かさない(ready 限定)', () => {
    const s0 = READY(METAS, []);
    const editing = { ...s0, phase: 'editing' as const };
    const r = reduce(editing, {
      type: 'SET_ENTRY_PARENT',
      lid: 'n1',
      parentLid: 'f1',
      relationId: 'x',
    });
    expect(r.events).toEqual([]);
  });
});

describe('いま見ているフォルダの中に作る(reducer)', () => {
  const METAS = [meta('f1', 1, 'folder'), meta('n0', 2)];

  it('🔴 親つき作成 ── 行と辺を **1 つの要求**で頼む(#258 のデータ欠損)', () => {
    const s0 = READY(METAS, []);
    const r = reduce(s0, {
      type: 'CREATE_ENTRY',
      archetype: 'text',
      lid: 'new1',
      title: '新しいノート',
      parentLid: 'f1',
      relationId: 'rel-c',
    });
    expect(
      getStructuralChildren('f1', r.state.entryMetas, r.state.relations).map((m) => m.lid),
    ).toEqual(['new1']);
    /**
     * 🔴 **要求は 1 つ**(#258)。直す前は `PERSIST_ENTRY` の後ろに
     * `REQUEST_SET_PARENT` を並べる 2 手で、effect が 1 件ずつ worker へ流すので
     * **行を書いた ack と辺の書込の間**にタブを閉じると親だけ飛んだ
     * ── ノートは残るのにルート直下に現れる(実測。smoke が全量実行でだけ落ちた)。
     * ⚠ 「2 つの要求を 1 回の enqueue にまとめる」では直らない(`await` で窓が開く)。
     */
    // ⚠ #348 で **選択が動いた 1 か所**から参照元も引く ── 作成は選択も動かす。
    //    #196 で **雛形集め**も乗った(作成から入った編集でも短縮語を効かせるため)。
    //    等値のまま**全部**書く(緩めると、余計な event が増えても気づけない ──
    //    実際この等値が 2026-08-25 に「1 つ増えた」を 3 件とも捕まえた)
    expect((r.events as Array<{ type: string }>).map((e) => e.type)).toEqual([
      'PERSIST_ENTRY',
      'REQUEST_SNIPPET_SCAN',
      'REQUEST_BACKLINKS',
    ]);
    expect(
      (r.events[0] as { parent?: unknown }).parent,
      '居場所が同じ要求に乗っていない(2 手に割れている)',
    ).toEqual({ parentLid: 'f1', relationId: 'rel-c' });
  });

  it('親を渡さなければ従来どおりルートに作る(辺は増えない)', () => {
    const s0 = READY(METAS, []);
    const r = reduce(s0, {
      type: 'CREATE_ENTRY',
      archetype: 'text',
      lid: 'new2',
      title: 'x',
    });
    expect(r.state.relations).toEqual([]);
    // ⚠ #348 で **選択が動いた 1 か所**から参照元も引く ── 作成は選択も動かす。
    //    #196 で **雛形集め**も乗った(作成から入った編集でも短縮語を効かせるため)。
    //    等値のまま**全部**書く(緩めると、余計な event が増えても気づけない ──
    //    実際この等値が 2026-08-25 に「1 つ増えた」を 3 件とも捕まえた)
    expect((r.events as Array<{ type: string }>).map((e) => e.type)).toEqual([
      'PERSIST_ENTRY',
      'REQUEST_SNIPPET_SCAN',
      'REQUEST_BACKLINKS',
    ]);
    // ⚠ 親が無いときは **`parent` を載せない**(載せると「ルートへ出す」= 辺を消す指示になる)
    expect((r.events[0] as { parent?: unknown }).parent).toBeUndefined();
  });

  it('🔴 入れ先が folder でなければ、断らずにルートへ作る', () => {
    // ⚠ ここで作成ごと断ると、user には「押しても何も起きない」に見える
    const s0 = READY(METAS, []);
    const r = reduce(s0, {
      type: 'CREATE_ENTRY',
      archetype: 'text',
      lid: 'new3',
      title: 'x',
      parentLid: 'n0', // folder ではない
      relationId: 'rel-x',
    });
    expect(r.state.entryMetas.has('new3')).toBe(true);
    expect(r.state.relations).toEqual([]);
    // ⚠ #348 で **選択が動いた 1 か所**から参照元も引く ── 作成は選択も動かす。
    //    #196 で **雛形集め**も乗った(作成から入った編集でも短縮語を効かせるため)。
    //    等値のまま**全部**書く(緩めると、余計な event が増えても気づけない ──
    //    実際この等値が 2026-08-25 に「1 つ増えた」を 3 件とも捕まえた)
    expect((r.events as Array<{ type: string }>).map((e) => e.type)).toEqual([
      'PERSIST_ENTRY',
      'REQUEST_SNIPPET_SCAN',
      'REQUEST_BACKLINKS',
    ]);
    // ⚠ 親が無いときは **`parent` を載せない**(載せると「ルートへ出す」= 辺を消す指示になる)
    expect((r.events[0] as { parent?: unknown }).parent).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────
// 画面(実クリック・実 change)
// ─────────────────────────────────────────────────────────────

beforeEach(() => {
  document.body.textContent = '';
});

function setup(metas: EntryMeta[], relations: Relation[]) {
  const root = document.createElement('div');
  document.body.append(root);
  const d = new Dispatcher();
  const regions = buildShell(root);
  const browse = new BrowseRouter(regions.sidebar, regions.browseHost);
  let mode: 'filer' | 'launcher' = 'filer';
  d.onState((s) => browse.render(s, mode));
  const status: string[] = [];
  bindActions(root, d, {
    setBrowse: (m) => {
      mode = m as typeof mode;
      browse.render(d.getState(), mode);
    },
    // ⚠ 一時の知らせ(行き先の一報)は**エラーとは別の口**
    showStatus: (t) => void status.push(t),
  });
  const parentCalls: Array<{ lid: string; parentLid: string | null; relationId: string }> = [];
  const persisted: Array<{ lid: string; entryOrder: number; parent?: unknown }> = [];
  /**
   * 🔴 **並べ替えは本文に触らない口を通る**(#178 の残り、2026-08-24)。
   * ⚠ 直す前は `persistEntry`(= 本文ごと書き戻す)を通っていた ── 別のタブ /
   *   窓が本文を書いていると、それを消していた(履歴にも残らない)。
   */
  const reordered: Array<{ lid: string; entryOrder: number }> = [];
  connectStoreEffects(d, {
    ...stubRevisionOps(),
    getBody: async () => '',
    // ⚠ **`opts` も受け取る**(#258)── 受け取らないと、effect 層が居場所を
    //   落とす変異を**誰も見ていない**(着地前レビュー 🔴-2)
    /**
     * ⚠ **題名だけの口**(#178)── 本物は本文に触らない。
     *   だから fake も本文を持たない(触らないものは持たない)。
     */
    renameEntry: async () => stubStamps(),
    replaceAssetRefs: () =>
      Promise.reject(new Error('この test では添付の差し替えを使わない')),
    reorderEntry: async (lid, entryOrder) => {
      reordered.push({ lid, entryOrder });
      return stubStamps();
    },
    persistEntry: async (e, opts) => {
      persisted.push({ lid: e.lid, entryOrder: e.entryOrder, parent: opts?.parent });
      return { ...stubStamps(), ...(opts?.parent ? { parentWritten: true } : {}) };
    },
    deleteEntry: async () => {},
    setEntryParent: async (lid, parentLid, relationId) => {
      parentCalls.push({ lid, parentLid, relationId });
    },
  });
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas, relations });
  const pane = root.querySelector<HTMLElement>('[data-pkc-browse-pane="filer"]')!;
  root.querySelector<HTMLElement>('[data-pkc-browse="filer"]')!.click();
  const q = <T extends HTMLElement>(sel: string) => pane.querySelector<T>(sel);
  const rows = () =>
    [...pane.querySelectorAll('tbody [data-pkc-entry]')].map((r) =>
      r.getAttribute('data-pkc-entry'),
    );
  /**
   * 🔴 **移す道は「行を右クリック →『移す…』→ 探して選ぶ」**(#813、2026-09-09)。
   *
   * ⚠ 直す前ここは帯の `<select data-pkc-field="move-target">` を回していたが、
   *   user 指示「**移動先指定プルダウン邪魔、利便性悪いし整理アプリに移行しよう**」で
   *   その口は外した。🔑 **主張は 1 つも変えていない** ── 同じ「入る / 出る /
   *   入れられない先は出さない / 編集中は断る」を、**残った道**で見る。
   */
  const rightClick = (lid: string): void => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
    (q<HTMLElement>(`tbody [data-pkc-entry="${lid}"]`) ?? pane).dispatchEvent(e);
  };
  /** いま出ている「探して選ぶ」窓の行(題名)。⚠ 出ていなければ `null`。 */
  const pickRows = (): string[] | null => {
    const list = openDialog()?.querySelector('[data-pkc-field="entry-pick-list"]') ?? null;
    if (list === null) return null;
    return [...list.querySelectorAll('button')].map((b) => b.textContent ?? '');
  };
  /**
   * 開いている窓を閉じる。
   * ⚠ **開いたまま it を終えない** ── `pickEntryInApp` は 1 本の queue に並ぶので、
   *   閉じ忘れると**次の it の窓が永久に開かない**(1 度これで外した)。
   */
  const pickCancel = (): void => {
    openDialog()?.querySelector<HTMLElement>('[data-pkc-field="dialog-cancel"]')?.click();
  };
  /** その窓で 1 行押す(題名の**前方一致**で選ぶ ── 「場所」の列が後ろに付く)。 */
  const pickChoose = (title: string): boolean => {
    const list = openDialog()?.querySelector('[data-pkc-field="entry-pick-list"]') ?? null;
    const btn = [...(list?.querySelectorAll('button') ?? [])].find((b) =>
      (b.textContent ?? '').startsWith(title),
    );
    if (btn === undefined) return false;
    (btn as HTMLElement).click();
    return true;
  };
  /**
   * 右クリック →「移す…」を押す(窓が開くところまで)。
   * ⚠ **押す口はメニューの中から取る** ── `root` の先頭から探すと、
   *   パンくずの「移す…」(#813 で足した、いま入っているフォルダを指す口)に当たり、
   *   **別のものを動かす**(実際にこれで 1 度外した)。
   */
  const startMove = (lid: string): void => {
    rightClick(lid);
    const menu = root.querySelector('[data-pkc-region="context-menu"]');
    menu?.querySelector<HTMLElement>('[data-pkc-action="move-to-folder"]')?.click();
  };
  const nudge = (dir: 'up' | 'down') =>
    q<HTMLButtonElement>(`[data-pkc-action="move-order-${dir}"]`);
  /**
   * 🔴 **フォルダへ入るのは 2 クリック**(#240 段①。user 指示 2026-08-17)。
   * ⚠ 1 クリックは**選ぶだけ** ── 直す前は現在地が選択の純関数だったので
   * 1 クリックで入っていた(その形は複数選択と両立しない)。
   */
  const enter = (lid: string) => {
    const row = q<HTMLElement>(`tbody [data-pkc-entry="${lid}"]`)!;
    row.click();
    row.click(); // ⚠ 2 回目(#240 段①)
  };
  const toRoot = () => q<HTMLElement>('[data-pkc-region="filer-breadcrumb"] button')!.click();

  return {
    root,
    d,
    pane,
    q,
    rows,
    startMove,
    pickRows,
    pickChoose,
    pickCancel,
    rightClick,
    parentCalls,
    persisted,
    reordered,
    nudge,
    enter,
    toRoot,
    status,
  };
}

describe('フォルダ整理の導線(画面)', () => {
  const METAS = [meta('f1', 1, 'folder'), meta('f2', 2, 'folder'), meta('n1', 3), meta('n2', 4)];

  it('🔴 選ぶ → 入れ先を選ぶ、で本当に入る(disk への要求まで届く)', async () => {
    const { q, rows, startMove, pickChoose, parentCalls, enter, d } = setup(METAS, []);
    expect(rows()).toEqual(['f1', 'f2', 'n1', 'n2']);

    q<HTMLElement>('tbody [data-pkc-entry="n1"]')!.click();
    await tick();
    startMove('n1');
    await tick();
    await tick();
    expect(pickChoose('t-f1'), '入れ先の窓に候補が出ていない(空振り)').toBe(true);
    await tick();

    /**
     * ① 🔴 **画面は動かない**(user 裁定 2026-08-18「OS のファイラ動作に似せる」)。
     * OS のファイラは入れた先へ勝手に移動しない ── 入れたものが**いまの場所から
     * 消える**のが標準の見え方である。⚠ 直す前は付いていく側だった。
     */
    expect(rows(), '入れた先へ勝手に移動した').toEqual(['f1', 'f2', 'n2']);
    expect(q('[data-pkc-region="filer-breadcrumb"]')!.textContent).not.toContain('t-f1');
    // ⚠ ただし**行き先は名乗る**(消えたのか入ったのか分からない、を作らない)
    // 🔴 知らせは「元に戻す」と同じ口(`OP_NOTICE`)に載る(#1087。移す口 4 つで同じ形にした)
    expect(d.getState().notice, '行き先を言っていない').toBe('1 件を「t-f1」へ移しました');
    // ② disk へ届く
    expect(parentCalls).toEqual([
      { lid: 'n1', parentLid: 'f1', relationId: expect.any(String) },
    ]);
    // ③ 入れた先には居る
    enter('f1');
    await tick();
    expect(rows()).toEqual(['n1']);
  });

  it('🔴 ルートへ出せる(入れたら出せない、を作らない)', async () => {
    const { q, rows, startMove, pickChoose, parentCalls, enter, d } = setup(METAS, [rel('r0', 'f1', 'n1')]);
    enter('f1'); // 2 クリックで入る(#240 段①)
    await tick();
    q<HTMLElement>('tbody [data-pkc-entry="n1"]')!.click();
    await tick();
    startMove('n1');
    await tick();
    // ⚠ 「ルート(いちばん上)」は**絞りが空のときだけ**先頭に出る(実装の規約)
    expect(pickChoose('ルート'), '出す先の窓に「ルート」が出ていない(空振り)').toBe(true);
    await tick();
    await tick();
    expect(parentCalls).toEqual([
      { lid: 'n1', parentLid: null, relationId: expect.any(String) },
    ]);
    // 🔴 出しても**中に居たまま**(OS ファイラと同じ)── f1 は空になる
    expect(rows(), '出した先へ勝手に移動した').toEqual([]);
    expect(d.getState().notice).toBe('1 件を「ルート」へ移しました');
    // ルートへ戻れば居る
    q<HTMLElement>('[data-pkc-region="filer-breadcrumb"] button')!.click();
    await tick();
    // 🔴 出したノートは、出し先(ルート)の末尾に並ぶ(台帳 #1852 N1 / 依頼 154 ②。直す前は作った順の途中 = n2 の前)
    expect(rows()).toEqual(['f1', 'f2', 'n2', 'n1']);
  });

  /**
   * 🔴 **動くのは「押した行」である**(選択に引きずられない)。
   * ⚠ 直す前は帯が `selectedLid` を指していたので、選び直しに追従しないと
   *   **別のノートが動く**形だった ── 右クリックの道でも同じ主張が要る
   *   (押した行の `data-pkc-entry` を読む)。
   */
  it('🔴 押した行が動く(別のノートが動かない)', async () => {
    const { q, startMove, pickChoose, parentCalls } = setup(METAS, []);
    // ⚠ **選んでいるのは n1、押すのは n2** ── 取り違えるとここで分かれる
    q<HTMLElement>('tbody [data-pkc-entry="n1"]')!.click();
    await tick();
    startMove('n2');
    await tick();
    expect(pickChoose('t-f1'), '入れ先の窓に候補が出ていない(空振り)').toBe(true);
    await tick();
    expect(parentCalls.map((c) => c.lid), '選んでいるほうが動いた').toEqual(['n2']);
  });

  it('🔴 入れられない先は一覧に出さない(押してから黙って断らない)', async () => {
    const metas = [meta('a', 1, 'folder'), meta('b', 2, 'folder')];
    const { startMove, pickRows, pickCancel } = setup(metas, [rel('r1', 'a', 'b')]);
    startMove('a');
    await tick();
    const shown = pickRows();
    expect(shown, '入れ先の窓が出ていない(空振り)').not.toBeNull();
    // ⚠ 出るのは**ルートだけ** ── 自分 a も 子 b も入れ先にならない
    expect(shown!.some((t) => t.startsWith('ルート')), 'ルートへ出す道が消えた').toBe(true);
    expect(shown!.some((t) => t.startsWith('t-a')), '自分自身が入れ先に出ている').toBe(false);
    expect(shown!.some((t) => t.startsWith('t-b')), '自分の子が入れ先に出ている').toBe(false);
    pickCancel();
  });

  it('🔴 移せるフォルダが 1 つも無く欄も空なら、「欄を空にする」とは言わず、ルートへ移せると言う', async () => {
    const { startMove, pickRows, pickCancel } = setup([meta('n1', 1), meta('n2', 2)], []);
    startMove('n1');
    await tick();
    const note = () =>
      openDialog()?.querySelector<HTMLElement>('[data-pkc-field="entry-pick-note"]')?.textContent ?? '';
    expect(pickRows(), '窓が出ていない(空振り)').not.toBeNull();
    expect(pickRows()!.some((t) => t.startsWith('ルート(いちばん上)')), '案内が指す行が無い').toBe(true);
    expect(note()).toBe('ここに移せるフォルダがありません(「ルート(いちばん上)」へは移せます)');
    pickCancel();
  });

  /**
   * 🔴 **いま入っているフォルダ自身を移す道**(#813)。
   * ⚠ 中に入ると**そのフォルダの行は表から消える**ので、行の右クリックでは動かせない
   *   ── 帯の `<select>` にしか無かった仕事である。捨てる前に置き直した。
   */
  it('🔴 いま入っているフォルダ自身を、パンくずから移せる', async () => {
    const { q, enter, pickChoose, parentCalls } = setup(METAS, []);
    enter('f1');
    await tick();
    const move = q<HTMLElement>('[data-pkc-field="crumb-move"]');
    expect(move, 'いま入っているフォルダを移す口が無い(動線を 1 つ失った)').not.toBeNull();
    expect(move!.getAttribute('data-pkc-entry'), '別のものを指している').toBe('f1');
    move!.click();
    await tick();
    await tick();
    expect(pickChoose('t-f2'), '入れ先の窓が出ていない(空振り)').toBe(true);
    await tick();
    expect(parentCalls).toEqual([{ lid: 'f1', parentLid: 'f2', relationId: expect.any(String) }]);
    // ⚠ ルートには出さない(移す物が無い)
    q<HTMLElement>('[data-pkc-region="filer-breadcrumb"] button')!.click();
    await tick();
    expect(
      q('[data-pkc-field="crumb-move"]'),
      'ルートに移す口が出ている(押しても何も起きない)',
    ).toBeNull();
  });

  it('何も選んでいなければ、何をすれば出るかを書く', () => {
    const { q } = setup(METAS, []);
    // ⚠ #813 で「居場所」のプルダウンは外した ── 戻っていないことを見る
    expect(q('[data-pkc-field="move-target"]'), '外したプルダウンが戻っている').toBeNull();
    expect(q('[data-pkc-field="filer-move-empty"]')?.textContent).toBe(
      '動かしたいものを選ぶと、ここで上下に並べ替えられます',
    );
  });

  it('🔴 いま見ているフォルダの中に作れる(押してからルートに落ちない)', async () => {
    const { root, q, rows, d, enter } = setup(METAS, []);
    enter('f1'); // 2 クリックで入る(#240 段①)
    await tick();
    // 作る先を**先に見せている**
    const where = q('[data-pkc-field="filer-create-target"]');
    expect(where, '作る先の案内が出ていない').not.toBeNull();
    expect(where!.textContent).toContain('t-f1');

    root.querySelector<HTMLElement>('[data-pkc-field="create-run"]')!.click();
    await tick();
    const created = d.getState().selectedLid!;
    expect(created).toBeTruthy();
    // 新しいノートは f1 の中に居る(scope は f1 のまま = 一覧に出る)
    expect(rows()).toContain(created);
    expect(
      getStructuralChildren('f1', d.getState().entryMetas, d.getState().relations).map(
        (m) => m.lid,
      ),
    ).toEqual([created]);
  });

  it('🔴 スマートフォルダを見ているときは、「入ります」と言わず、作る前に断る(依頼 338)', async () => {
    const SM = [meta('f1', 1, 'folder'), meta('s1', 2, 'smart'), meta('n1', 3)];
    const { root, q, d, status } = setup(SM, []);
    d.dispatch({ type: 'SET_SCOPE', lid: 's1' });
    await tick();
    const where = q('[data-pkc-field="filer-create-target"]');
    expect(where, '作る先の案内が出ていない').not.toBeNull();
    // 🔴 #1982 ③-c: 行には短く出し(隠さない ── user 指示 2026-11-22)、全文は title に置く
    // 🔴 #2129: 行の字は断りではなく説明(作った直後に入る場所で「作れなかった」と読ませない)
    expect(where!.textContent).toBe('条件で集まるフォルダ(新しく作るのはルートかふつうのフォルダ)');
    expect(where!.textContent, '🔴 中に居るだけで断りの字を出した').not.toContain('作れません');
    expect(where!.hasAttribute('data-pkc-hint-only'), 'スマートフォルダの説明が見えない字になっている').toBe(false);
    expect(where!.title).toBe('スマートフォルダは条件で集まる場所なので、中には新しく作りません。ルートかふつうのフォルダを開いてから作ってください');
    expect(where!.textContent, '入らない先に「入ります」と言った').not.toContain('入ります');

    const before = d.getState().entryMetas.size;
    root.querySelector<HTMLElement>('[data-pkc-field="create-run"]')!.click();
    await tick();
    // 🔴 作る前に断る ── 作ってから「ルートに作りました」と言わない(2 ペインと同じ答え)
    expect(d.getState().entryMetas.size, '断るはずが作ってしまった').toBe(before);
    expect(d.getState().phase, '断るはずが編集に入った').toBe('ready');
    expect(d.getState().error).toBe('スマートフォルダの中には作れません。ルートか、ふつうのフォルダを開いてください');
    expect(status.at(-1) ?? '', '「ルートに作りました」と言った').not.toContain('ルートに作りました');
    // 対照群: ふつうのフォルダでは作れる
    d.dispatch({ type: 'SET_SCOPE', lid: 'f1' });
    await tick();
    root.querySelector<HTMLElement>('[data-pkc-field="create-run"]')!.click();
    await tick();
    expect(d.getState().entryMetas.size, '対照群:ふつうのフォルダでは作れる').toBe(before + 1);
  });

  it('🔴 左の列の名前の打ち替え: Safari の変換確定の Enter(keyCode 229)では確定しない', async () => {
    const { q, d } = setup(METAS, []);
    d.dispatch({ type: 'ROW_RENAME_BEGIN', lid: 'n1' });
    await tick();
    const input = q<HTMLInputElement>('[data-pkc-field="row-rename"]');
    expect(input, '前提: 打ち替えの欄が出ていない').not.toBeNull();
    input!.value = '変換中の字';
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }));
    expect(d.getState().entryMetas.get('n1')?.title, '変換確定の Enter で確定した').toBe('t-n1');
    expect(d.getState().renamingLid, '打ち替えが終わった').toBe('n1');
    // 対照群: 普通の Enter なら確定する
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
    expect(d.getState().entryMetas.get('n1')?.title).toBe('変換中の字');
  });

  it('ルートに居るときの作成は、これまでどおりルートに作る', async () => {
    const { root, d } = setup(METAS, []);
    root.querySelector<HTMLElement>('[data-pkc-field="create-run"]')!.click();
    await tick();
    expect(d.getState().relations).toEqual([]);
  });

  /**
   * 🔴 **ルートでスマートフォルダを作ると、作れて、作れたと言い、断りの字は出さない**(#2129)。
   * 直す前は作った直後に中へ入り、一覧 0 件 + 注意の色の「ここには作れません」── 「作れなかった」としか読めず、
   * もう一度押すと本当に断られた。
   */
  it('🔴 ルートで ▼ からスマートフォルダを作る ── 作れて中に入り、作れたと言う / 中でもう一度押すと断る(#2129)', async () => {
    const { root, q, d, status } = setup(METAS, []);
    expect(d.getState().scopeLid, '前提: ルートに居ない').toBeNull();
    const before = d.getState().entryMetas.size;
    const item = root.querySelector<HTMLElement>('[data-pkc-region="create-menu"] [data-pkc-archetype="smart"]');
    expect(item, '前提: ▼ の一覧にスマートフォルダが無い').not.toBeNull();
    item!.click();
    await tick();
    const made = [...d.getState().entryMetas.values()].filter((m) => m.archetype === 'smart');
    expect(made.length, 'スマートフォルダが作れていない').toBe(1);
    expect(d.getState().entryMetas.size).toBe(before + 1);
    expect(d.getState().relations, 'ルートで作ったのにどこかのフォルダへ入れた').toEqual([]);
    expect(d.getState().error ?? null, '🔴 作れたのに失敗を知らせた').toBeNull();
    expect(d.getState().scopeLid, '作った直後にその中へ入っていない').toBe(made[0]!.lid);
    expect(status.at(-1), '🔴 作れたことを言っていない').toBe(SMART_CREATED_NOTE);
    const where = q('[data-pkc-field="filer-create-target"]')!;
    expect(where.textContent, '🔴 作った直後に断りの字を出した').not.toContain('作れません');
    expect(where.hasAttribute('data-pkc-smart-inside')).toBe(true);
    // 中で実際に作ろうとしたときだけ断る
    root.querySelector<HTMLElement>('[data-pkc-field="create-run"]')!.click();
    await tick();
    expect(d.getState().entryMetas.size, '中で作ってしまった').toBe(before + 1);
    expect(d.getState().error).toBe('スマートフォルダの中には作れません。ルートか、ふつうのフォルダを開いてください');
  });
});

/**
 * 🔴 **並べ替え**(2026-08-06。user 報告 2-10「並べ替えの手段が無い」)。
 *
 * 直す前は `entryOrder` が**作成順に固定**で、action にも UI にも動かす道が
 * 無かった(取り込んだ順のまま一生並ぶ)。
 *
 * ⚠ 観測点は「`entryOrder` が変わったか」ではなく **並びが入れ替わったか**
 * (`order` と一覧の行)。値だけ見ると、同値のときに何も起きていないのを
 * 「書き換えた」と読んでしまう。
 */
describe('並べ替え(reducer)', () => {
  const METAS = [meta('a', 1), meta('b', 2), meta('c', 3)];

  it('🔴 下へ ── 並びが入れ替わり、2 件ぶんの永続化を要求する', () => {
    const s0 = READY(METAS, []);
    expect(s0.order).toEqual(['a', 'b', 'c']);
    const r = reduce(s0, { type: 'MOVE_ENTRY_ORDER', lid: 'a', direction: 'down' });
    expect(r.state.order, '並びが動いていない').toEqual(['b', 'a', 'c']);
    expect(r.events).toEqual([
      {
        type: 'REQUEST_REORDER',
        entries: [
          { lid: 'a', title: 't-a', archetype: 'text', entryOrder: 2 },
          { lid: 'b', title: 't-b', archetype: 'text', entryOrder: 1 },
        ],
        moved: 'a',
        // 🔴 断られたら画面を戻す値(#2382)
        previous: [
          { lid: 'a', entryOrder: 1 },
          { lid: 'b', entryOrder: 2 },
        ],
      },
    ]);
  });

  it('上へも同じ(向きだけ違う)', () => {
    const s0 = READY(METAS, []);
    const r = reduce(s0, { type: 'MOVE_ENTRY_ORDER', lid: 'c', direction: 'up' });
    expect(r.state.order).toEqual(['a', 'c', 'b']);
  });

  it('🔴 端では何も起きない(書込も出ない)', () => {
    const s0 = READY(METAS, []);
    for (const [lid, direction] of [
      ['a', 'up'],
      ['c', 'down'],
    ] as const) {
      const r = reduce(s0, { type: 'MOVE_ENTRY_ORDER', lid, direction });
      expect(r.state, `${lid} を ${direction} で動かしてしまった`).toBe(s0);
      expect(r.events).toEqual([]);
    }
  });

  /**
   * ⚠ **値を振り直さない**(交換する)。`entryOrder` は container 全体で 1 本の
   * 数直線なので、兄弟を 0..n-1 で振り直すと**別のフォルダの entry と噛み合う**。
   */
  it('🔴 別のフォルダの並びに触らない(値は交換するだけ)', () => {
    const metas = [
      meta('f1', 1, 'folder'),
      meta('x', 2),
      meta('y', 3),
      meta('f2', 4, 'folder'),
      meta('p', 5),
      meta('q', 6),
    ];
    const s0 = READY(metas, [
      rel('r1', 'f1', 'x'),
      rel('r2', 'f1', 'y'),
      rel('r3', 'f2', 'p'),
      rel('r4', 'f2', 'q'),
    ]);
    const r = reduce(s0, { type: 'MOVE_ENTRY_ORDER', lid: 'x', direction: 'down' });
    expect(
      getStructuralChildren('f1', r.state.entryMetas, r.state.relations).map((m) => m.lid),
    ).toEqual(['y', 'x']);
    // 別のフォルダ側は 1 件も動いていない(値も並びも)
    expect(
      getStructuralChildren('f2', r.state.entryMetas, r.state.relations).map((m) => m.lid),
    ).toEqual(['p', 'q']);
    for (const lid of ['f1', 'f2', 'p', 'q']) {
      expect(r.state.entryMetas.get(lid)!.entryOrder, `${lid} の値が動いた`).toBe(
        s0.entryMetas.get(lid)!.entryOrder,
      );
    }
  });

  it('🔴 隣は「同じ親の下の隣」(別のフォルダの entry を巻き込まない)', () => {
    // 値の上では f1 の子 x(2)の次は f2(3)だが、兄弟ではない
    const metas = [meta('f1', 1, 'folder'), meta('x', 2), meta('f2', 3, 'folder'), meta('y', 4)];
    const s0 = READY(metas, [rel('r1', 'f1', 'x'), rel('r2', 'f1', 'y')]);
    const r = reduce(s0, { type: 'MOVE_ENTRY_ORDER', lid: 'x', direction: 'down' });
    // x の隣は y(同じ f1 の子)── f2 は動かない
    expect(r.state.entryMetas.get('f2')!.entryOrder).toBe(3);
    expect(
      getStructuralChildren('f1', r.state.entryMetas, r.state.relations).map((m) => m.lid),
    ).toEqual(['y', 'x']);
  });

  /**
   * ⚠ **同値のとき**は交換しても何も起きない(並びは lid で決まっているから)。
   * 取り込んだデータでは実際に同値が起きる ── ここを落とすと
   * 「押しても動かない」黙りになる。
   */
  it('🔴 entryOrder が同値でも動く(交換では足りない場合)', () => {
    const s0 = READY([meta('a', 5), meta('b', 5)], []);
    expect(s0.order, '前提: 同値は lid 順').toEqual(['a', 'b']);
    const r = reduce(s0, { type: 'MOVE_ENTRY_ORDER', lid: 'b', direction: 'up' });
    expect(r.state.order, '同値だと押しても動かない').toEqual(['b', 'a']);
    expect(r.events).toEqual([
      {
        type: 'REQUEST_REORDER',
        entries: [{ lid: 'b', title: 't-b', archetype: 'text', entryOrder: 4 }],
        moved: 'b',
        previous: [{ lid: 'b', entryOrder: 5 }],
      },
    ]);
  });

  it('編集中は動かさない(ready 限定)', () => {
    const s0 = READY(METAS, []);
    const r = reduce({ ...s0, phase: 'editing' as const }, {
      type: 'MOVE_ENTRY_ORDER',
      lid: 'a',
      direction: 'down',
    });
    expect(r.events).toEqual([]);
  });

  /**
   * 🔴 **並べ方の規則は 1 つ**(CLAUDE.md「同じ判定が 2 か所に生えたら parity test」)。
   *
   * 一覧は `state.order`(reducer が引く)、ファイラは `getRootEntries`(features)で
   * 描く ── 2 か所が別の規則で並べると、「隣」がどちらの画面を指すのか決まらない。
   * ⚠ 同値かつ **渡された順が lid 順と逆**でないと、この食い違いは現れない
   *   (安定ソートが渡された順を保つので、偶然一致してしまう)。
   */
  it('🔴 一覧の並びとファイラの並びが一致する(同値・逆順で渡しても)', () => {
    const s0 = READY([meta('b', 5), meta('a', 5)], []);
    expect(getRootEntries(s0.entryMetas, s0.relations).map((m) => m.lid)).toEqual(s0.order);
    expect(s0.order, '前提: 同値は lid 順に正規化される').toEqual(['a', 'b']);
  });
});

describe('並べ替えの導線(画面)', () => {
  const METAS = [meta('n1', 1), meta('n2', 2), meta('n3', 3)];

  it('🔴 押すと一覧の並びが変わり、disk へ 2 件書く', async () => {
    const { q, rows, nudge, reordered, persisted } = setup(METAS, []);
    q<HTMLElement>('tbody [data-pkc-entry="n1"]')!.click();
    await tick();
    nudge('down')!.click();
    await tick();
    expect(rows(), '画面の並びが変わっていない').toEqual(['n2', 'n1', 'n3']);
    // ⚠ **2 件**(交換なので片方だけ書くと disk の並びが壊れる)
    expect(reordered).toEqual([
      { lid: 'n1', entryOrder: 2 },
      { lid: 'n2', entryOrder: 1 },
    ]);
    /**
     * 🔴 **本文を書き戻していない**(#178 の残り、2026-08-24)。
     * ⚠ ここが `persistEntry` を通っていた間、並べ替えは
     *   「読んで → 本文ごと書き戻す」形だったので、その隙に別のタブ / 窓が
     *   本文を書いていると**それを消していた**(しかも amend なので履歴にも残らない)。
     * 🔑 触らなければ、衝突しうる状態そのものが消える。
     */
    expect(persisted, '並べ替えが本文を書き戻している').toEqual([]);
  });

  it('🔴 端では押せない(押して黙って断らない)', async () => {
    const { q, nudge } = setup(METAS, []);
    q<HTMLElement>('tbody [data-pkc-entry="n1"]')!.click();
    await tick();
    expect(nudge('up')!.disabled, '先頭なのに「上へ」が押せる').toBe(true);
    expect(nudge('down')!.disabled).toBe(false);
    q<HTMLElement>('tbody [data-pkc-entry="n3"]')!.click();
    await tick();
    expect(nudge('up')!.disabled).toBe(false);
    expect(nudge('down')!.disabled, '末尾なのに「下へ」が押せる').toBe(true);
  });

  it('🔴 手動の順でないときは「上へ / 下へ」を押せなくして、理由を言う(見えない順を黙って動かさない)', async () => {
    const { q, nudge, d, reordered } = setup(METAS, []);
    q<HTMLElement>('tbody [data-pkc-entry="n2"]')!.click();
    await tick();
    expect(nudge('up')!.disabled, '前提: 手動の順なら真ん中の行は押せる').toBe(false);
    d.dispatch({ type: 'SET_ENTRY_SORT', sort: 'title' });
    await tick();
    for (const dir of ['up', 'down'] as const) {
      expect(nudge(dir)!.disabled, `題名順なのに「${dir}」が押せる`).toBe(true);
      expect(nudge(dir)!.title).toBe('並び順が「自分で並べた順」のときだけ動かせます');
    }
    // キーボードなどで押された場合も、順を動かさず同じ字で断る
    nudge('up')!.disabled = false;
    nudge('up')!.click();
    await tick();
    expect(reordered, '見えない並びを黙って書き換えた').toEqual([]);
    expect(d.getState().error ?? '').toContain('並び順が「自分で並べた順」のときだけ動かせます');
  });

  it('🔴 2 ペインなど別の口で並び順が変わったら、左の並び順の欄も追従する', async () => {
    const { root, d } = setup(METAS, []);
    const sel = root.querySelector<HTMLSelectElement>('select[data-pkc-field="entry-sort"]')!;
    expect(sel.value).toBe('manual');
    d.dispatch({ type: 'SET_ENTRY_SORT', sort: 'title' });
    expect(sel.value, '欄が「自分で並べた順」のまま古い').toBe('title');
    d.dispatch({ type: 'SET_ENTRY_SORT', sort: 'manual' });
    expect(sel.value).toBe('manual');
  });

  it('🔴 選び直すと並べ替えも追従する(別のノートが動かない)', async () => {
    // ⚠ 同一 scope 内の選択変更は表を作り直さない速い経路 ── 帯の更新を
    //    忘れると、押したときに**前に選んでいたもの**が動く
    const { q, nudge, rows } = setup(METAS, []);
    q<HTMLElement>('tbody [data-pkc-entry="n1"]')!.click();
    await tick();
    q<HTMLElement>('tbody [data-pkc-entry="n3"]')!.click();
    await tick();
    expect(nudge('up')!.getAttribute('data-pkc-entry')).toBe('n3');
    nudge('up')!.click();
    await tick();
    expect(rows()).toEqual(['n1', 'n3', 'n2']);
  });

  it('フォルダの中でも並べ替えられる(root だけの機能にしない)', async () => {
    const metas = [meta('f1', 1, 'folder'), meta('x', 2), meta('y', 3)];
    const { q, rows, nudge, enter } = setup(metas, [rel('r1', 'f1', 'x'), rel('r2', 'f1', 'y')]);
    enter('f1'); // 2 クリックで入る(#240 段①)
    await tick();
    q<HTMLElement>('tbody [data-pkc-entry="x"]')!.click();
    await tick();
    nudge('down')!.click();
    await tick();
    expect(rows()).toEqual(['y', 'x']);
  });
});

/**
 * 🔴 **掴んで落とす(#240 段④)の unit**(着地前レビュー 8)。
 *
 * ⚠ 段④ には unit が 1 件も無く、smoke 1 本が「入る・出る」だけを見ていた ──
 * **印ごと運ぶ / 落とし先の印 / フォルダ以外に落とせない**は誰も守っていなかった。
 * ⚠ 「happy-dom に `DataTransfer` が無いから届かない」は誤り ── 実装が使うのは
 * `types` / `getData` / `setData` / `dropEffect` の 4 つだけなので、最小の stub で回せる。
 */
const PKC_DRAG = 'application/x-pkc-lids';

function dataTransfer(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    dropEffect: 'none',
    effectAllowed: 'none',
    get types(): string[] {
      return [...data.keys()];
    },
    getData: (t: string) => data.get(t) ?? '',
    setData: (t: string, v: string) => void data.set(t, v),
    files: { length: 0, item: () => null },
    items: [] as unknown[],
  };
}

function dragEvent(type: string, dt: ReturnType<typeof dataTransfer>): Event {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: dt });
  return e;
}

describe('掴んで落とす(#240 段④)', () => {
  const METAS = [meta('f1', 1, 'folder'), meta('f2', 2, 'folder'), meta('n1', 3), meta('n2', 4)];

  beforeEach(() => {
    document.body.textContent = '';
  });

  it('🔴 落とし先はフォルダの行とパンくずだけ(ノートの行では受けない)', () => {
    const { q } = setup(METAS, []);
    expect(q('tbody [data-pkc-entry="f1"]')!.getAttribute('data-pkc-drop')).toBe('folder');
    expect(
      q('tbody [data-pkc-entry="n1"]')!.hasAttribute('data-pkc-drop'),
      'ノートの行にも落とせる印が付いている',
    ).toBe(false);
    expect(q('[data-pkc-region="filer-breadcrumb"] button')!.getAttribute('data-pkc-drop')).toBe(
      'crumb',
    );
  });

  it('🔴 掴んだ行に印が付いていれば**印ごと**運ぶ', () => {
    const { q, d } = setup(METAS, []);
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
    d.dispatch({ type: 'TOGGLE_SELECT', lid: 'n2' });
    const dt = dataTransfer();
    q('tbody [data-pkc-entry="n1"]')!.dispatchEvent(dragEvent('dragstart', dt));
    expect(dt.getData(PKC_DRAG).split(' ').sort(), '印を付けた分が運ばれない').toEqual([
      'n1',
      'n2',
    ]);
  });

  it('印の付いていない行を掴んだら、その 1 件だけ運ぶ', () => {
    const { q, d } = setup(METAS, []);
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
    const dt = dataTransfer();
    q('tbody [data-pkc-entry="n2"]')!.dispatchEvent(dragEvent('dragstart', dt));
    expect(dt.getData(PKC_DRAG)).toBe('n2');
  });

  it('🔴 落とすとその中へ入り、永続化まで要求する', async () => {
    const { q, d, parentCalls } = setup(METAS, []);
    const dt = dataTransfer({ [PKC_DRAG]: 'n1 n2' });
    q('tbody [data-pkc-entry="f1"]')!.dispatchEvent(dragEvent('drop', dt));
    await tick();
    expect(
      getStructuralChildren('f1', d.getState().entryMetas, d.getState().relations).map(
        (m) => m.lid,
      ),
    ).toEqual(['n1', 'n2']);
    expect(parentCalls.map((c) => c.lid), 'disk への要求が出ていない').toEqual(['n1', 'n2']);
    // 🔴 **落とした先へは付いていかない**(user 裁定 2026-08-18)── 行き先は名乗る
    expect(d.getState().scopeLid, '落とした先へ勝手に移動した').toBeNull();
  });

  it('🔴 既にそこに居たものも件数に数える(押した数と合わせる)', async () => {
    // ⚠ user は 2 件を掴んで落としている ── 「1 件」と言われると、もう 1 件が
    //   どうなったのか分からない(実際は両方そこに在る)
    // n1 は既に f1 の中 ── そこへ n1 と n2 の 2 件を落とす
    const { q, d } = setup(METAS, [rel('r0', 'f1', 'n1')]);
    q('tbody [data-pkc-entry="f1"]')!.dispatchEvent(
      dragEvent('drop', dataTransfer({ [PKC_DRAG]: 'n1 n2' })),
    );
    await tick();
    expect(d.getState().error ?? '', '断りが出ている').not.toContain('入れられません');
    expect(d.getState().notice, '押した数と合っていない').toBe('2 件を「t-f1」へ移しました');
  });

  it('🔴 全部すでにそこに居たら「入れました」と言わない(動いていないのに動いたと言わない)', async () => {
    const { q, d, status } = setup(METAS, [rel('r0', 'f1', 'n1')]);
    const before = d.getState().relations;
    q('tbody [data-pkc-entry="f1"]')!.dispatchEvent(dragEvent('drop', dataTransfer({ [PKC_DRAG]: 'n1' })));
    await tick();
    expect(d.getState().relations, '前提: 何も動いていない').toBe(before);
    expect(status.at(-1), '動いていないのに入れたと言っている').toBe('すでに「t-f1」に入っています');
  });

  it('🔴 断られた分は件数に入れない(知らせと断りが食い違わない)', async () => {
    /**
     * 🔴 **知らせは「いまそこに在る数」を言う**(2026-08-18 の着地前レビュー M-3)。
     * ⚠ 直す前は**断りが混じる筋を通る test が 1 本も無かった**ので、件数を
     * 「掴んだ数」(`lids.length`)にすり替える変異が生き延びる ── そうなると
     * 画面には「**2 件を「t-f1」へ移しました — ⚠ 1 件は入れられませんでした**」と
     * **自分同士で矛盾する 1 行**が出る。
     * ⚠ フォルダは自分の中へは入れられないので、`f1` と `n1` を `f1` へ落とすと
     *   `f1` だけが断られる(= 掴んだ 2 件・入った 1 件)。
     */
    const { q, d } = setup(METAS, []);
    q('tbody [data-pkc-entry="f1"]')!.dispatchEvent(
      dragEvent('drop', dataTransfer({ [PKC_DRAG]: 'f1 n1' })),
    );
    await tick();
    // 空振り防止 ── 断りが実際に起きた筋であること
    expect(d.getState().error ?? '', '断られた 1 件が言われていない').toContain(
      '1 件は入れられませんでした',
    );
    expect(d.getState().notice, '断られた分まで「入れました」と数えた').toBe(
      '1 件を「t-f1」へ移しました',
    );
  });

  it('🔴 落とせない場所へ移ったら、光っていた先の印を消す', () => {
    const { q } = setup(METAS, []);
    const folder = q<HTMLElement>('tbody [data-pkc-entry="f1"]')!;
    const note = q<HTMLElement>('tbody [data-pkc-entry="n1"]')!;
    folder.dispatchEvent(dragEvent('dragover', dataTransfer({ [PKC_DRAG]: 'n1' })));
    expect(folder.hasAttribute('data-pkc-dropping')).toBe(true);
    note.dispatchEvent(dragEvent('dragover', dataTransfer({ [PKC_DRAG]: 'n1' })));
    expect(
      folder.hasAttribute('data-pkc-dropping'),
      '落とせない所へ移ったのに、前の行が光ったまま',
    ).toBe(false);
  });

  it('🔴 既にそこに居るものを落としても、入れ子の断りを出さない', async () => {
    const { q, d } = setup(METAS, []);
    // ルート直下の n1 を、パンくずの「ルート」へ落とす
    q('[data-pkc-region="filer-breadcrumb"] button')!.dispatchEvent(
      dragEvent('drop', dataTransfer({ [PKC_DRAG]: 'n1' })),
    );
    await tick();
    expect(
      d.getState().error ?? '',
      '理由の違う断りが出た(user は入れ子の話だと読む)',
    ).not.toContain('自分の中');
  });

  it('🔴 輪になる落とし方は断る(黙って捨てない)', async () => {
    const { q, d } = setup(METAS, [rel('r1', 'f1', 'f2')]);
    // f1 を、自分の子孫である f2 の中へ
    // ⚠ **ここで行を押さない** ── 本文が返る(`BODY_LOADED`)と `error` が消えるので、
    //   断りの観測点が壊れる(1 稿目で実際に「無言で捨てている」と誤読した)
    const dt = dataTransfer({ [PKC_DRAG]: 'f1' });
    q<HTMLElement>('tbody [data-pkc-entry="f1"]')!.dispatchEvent(dragEvent('drop', dt));
    await tick();
    expect(d.getState().error ?? '', '無言で捨てている').toContain('自分の中');
  });
});

/**
 * 🔴 **並べ替えのドラッグ&ドロップ**(#215)。行を**別の行の上半分 / 下半分**に落とすと、
 * 移動ではなく**並べ替え**になる(フォルダの行の真ん中は今までどおり「中へ入れる」)。
 *
 * ⚠ happy-dom は要素に大きさを持たないので、行の `getBoundingClientRect` を差して
 *   「上半分 / 下半分 / 真ん中」を作る(実物の座標は smoke `organize` が見る)。
 * ⚠ 規則は既存の `MOVE_ENTRY_ORDER`(隣と入れ替える)を着くまで撃つ形 ── だから
 *   disk への要求(`reorderEntry`)も既存の口から出る。
 */
describe('行の上半分 / 下半分に落とすと並べ替え(#215)', () => {
  const METAS = [meta('f1', 1, 'folder'), meta('f2', 2, 'folder'), meta('n1', 3), meta('n2', 4), meta('n3', 5), meta('n4', 6)];

  beforeEach(() => {
    document.body.textContent = '';
  });

  /** 行に大きさ(top 100 / 高さ 20)を持たせて、y の位置で落とす。 */
  function edgeDrag(type: string, dt: ReturnType<typeof dataTransfer>, row: HTMLElement, clientY: number): void {
    Object.defineProperty(row, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 100, bottom: 120, height: 20, left: 0, right: 200, width: 200, x: 0, y: 100 }),
    });
    const e = dragEvent(type, dt);
    Object.defineProperty(e, 'clientY', { value: clientY });
    row.dispatchEvent(e);
  }

  it('🔴 上半分に落とすと、その行の前へ(disk への要求まで)', async () => {
    const { q, rows, reordered, status } = setup(METAS, []);
    expect(rows(), '前提が崩れている').toEqual(['f1', 'f2', 'n1', 'n2', 'n3', 'n4']);
    edgeDrag('drop', dataTransfer({ [PKC_DRAG]: 'n3' }), q('tbody [data-pkc-entry="n1"]')!, 102);
    await tick();
    expect(rows(), '前へ動いていない').toEqual(['f1', 'f2', 'n3', 'n1', 'n2', 'n4']);
    expect(reordered.length, 'disk への並べ替えの要求が出ていない').toBeGreaterThan(0);
    expect(status.at(-1)).toBe('1 件を並べ替えました');
  });

  it('🔴 下半分に落とすと、その行の後ろへ', async () => {
    const { q, rows } = setup(METAS, []);
    edgeDrag('drop', dataTransfer({ [PKC_DRAG]: 'n1' }), q('tbody [data-pkc-entry="n3"]')!, 118);
    await tick();
    expect(rows(), '後ろへ動いていない').toEqual(['f1', 'f2', 'n2', 'n3', 'n1', 'n4']);
  });

  it('⚠ 対照群 ── フォルダの行の真ん中に落とすと、今までどおり中へ入る', async () => {
    const { q, rows, parentCalls, reordered } = setup(METAS, []);
    edgeDrag('drop', dataTransfer({ [PKC_DRAG]: 'n1' }), q('tbody [data-pkc-entry="f1"]')!, 110);
    await tick();
    expect(parentCalls.map((c) => c.lid), '中へ入っていない').toEqual(['n1']);
    // 🔴 隣と入れ替える並べ替えは走らない。書くのは「移し先の末尾へ置く」1 件の並びの値だけ(台帳 #1852 N1 / 依頼 154 ②。全体の末尾 = 最大 6 の次の 7)
    expect(reordered, '中へ入れたのに、隣との並べ替えが走った / 末尾へ置く 1 件が書かれていない').toEqual([
      { lid: 'n1', entryOrder: 7 },
    ]);
    expect(rows()).toEqual(['f1', 'f2', 'n2', 'n3', 'n4']);
  });

  it('🔴 フォルダの行でも、上端なら前へ並べ替え(中へは入らない)', async () => {
    const { q, rows, parentCalls } = setup(METAS, []);
    edgeDrag('drop', dataTransfer({ [PKC_DRAG]: 'n4' }), q('tbody [data-pkc-entry="f1"]')!, 101);
    await tick();
    expect(parentCalls, 'フォルダの端に落としたのに中へ入った').toEqual([]);
    expect(rows()).toEqual(['n4', 'f1', 'f2', 'n1', 'n2', 'n3']);
  });

  it('🔴 印を付けた複数を落としても、元の並びのまま入る(前へ / 後ろへ)', async () => {
    const { q, rows } = setup(METAS, []);
    edgeDrag('drop', dataTransfer({ [PKC_DRAG]: 'n1 n2' }), q('tbody [data-pkc-entry="n4"]')!, 102);
    await tick();
    expect(rows()).toEqual(['f1', 'f2', 'n3', 'n1', 'n2', 'n4']);
    edgeDrag('drop', dataTransfer({ [PKC_DRAG]: 'f1 f2' }), q('tbody [data-pkc-entry="n1"]')!, 118);
    await tick();
    expect(rows(), '後ろへ複数を落としたら並びが崩れた').toEqual(['n3', 'n1', 'f1', 'f2', 'n2', 'n4']);
  });

  it('🔴 掴んで通ると、落ちる側の辺に印が出る(真ん中へ移れば消える)', () => {
    const { q } = setup(METAS, []);
    const note = q<HTMLElement>('tbody [data-pkc-entry="n1"]')!;
    const folder = q<HTMLElement>('tbody [data-pkc-entry="f1"]')!;
    edgeDrag('dragover', dataTransfer({ [PKC_DRAG]: 'n2' }), note, 102);
    expect(note.getAttribute('data-pkc-drop-edge')).toBe('before');
    edgeDrag('dragover', dataTransfer({ [PKC_DRAG]: 'n2' }), note, 118);
    expect(note.getAttribute('data-pkc-drop-edge')).toBe('after');
    edgeDrag('dragover', dataTransfer({ [PKC_DRAG]: 'n2' }), folder, 110);
    expect(note.hasAttribute('data-pkc-drop-edge'), '別の所へ移ったのに線が残っている').toBe(false);
    expect(folder.hasAttribute('data-pkc-dropping'), 'フォルダの真ん中で光らない').toBe(true);
    edgeDrag('dragover', dataTransfer({ [PKC_DRAG]: 'n2' }), folder, 102);
    expect(folder.hasAttribute('data-pkc-dropping'), '端へ移ったのに中へ入れる印が残っている').toBe(false);
    expect(folder.getAttribute('data-pkc-drop-edge')).toBe('before');
  });

  it('🔴 手動の順で見ていないときは、線を出さず受けもしない(光るのに断られる操作にしない。#1087)', async () => {
    const { q, rows, d, reordered } = setup(METAS, []);
    d.dispatch({ type: 'SET_ENTRY_SORT', sort: 'title' });
    const before = rows();
    const note = q<HTMLElement>('tbody [data-pkc-entry="n1"]')!;
    const over = dragEvent('dragover', dataTransfer({ [PKC_DRAG]: 'n3' }));
    Object.defineProperty(over, 'clientY', { value: 102 });
    note.dispatchEvent(over);
    expect(over.defaultPrevented, '受けないはずの落とし先を受けた').toBe(false);
    expect(note.hasAttribute('data-pkc-drop-edge'), '効かないのに線が光った').toBe(false);
    edgeDrag('drop', dataTransfer({ [PKC_DRAG]: 'n3' }), note, 102);
    await tick();
    expect(reordered).toEqual([]);
    expect(rows()).toEqual(before);
  });

  it('🔴 別のフォルダの物は並べ替えない(理由を出す)', async () => {
    const { q, d, reordered } = setup(METAS, [rel('r1', 'f1', 'n1')]);
    // n1 は f1 の中。ルートに見えている n2 の上半分へ落とす
    edgeDrag('drop', dataTransfer({ [PKC_DRAG]: 'n1' }), q('tbody [data-pkc-entry="n2"]')!, 102);
    await tick();
    expect(d.getState().error ?? '', '無言で捨てた').toContain('同じフォルダの中');
    expect(reordered).toEqual([]);
  });
});

describe('居場所を変える口は 1 本(着地前レビュー 7)', () => {
  const METAS = [meta('f1', 1, 'folder'), meta('n1', 2)];

  beforeEach(() => {
    document.body.textContent = '';
  });

  it('🔴 編集中は「移す…」でも断る(無言で捨てない)', async () => {
    const { pickRows, d, q, enter } = setup(METAS, []);
    // ⚠ **行の右クリックには、そもそも「移す…」が出ない**(#690 ④ A′ ──
    //    編集中の行のメニューは「別の窓で開く」1 行だけ)。だから
    //    **編集中でも押せる口**(パンくずの「移す…」)で断りを見る。
    enter('f1');
    await tick();
    q<HTMLElement>('tbody [data-pkc-entry="n1"]')?.click();
    d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: '' });
    d.dispatch({ type: 'START_EDIT' });
    const move = q<HTMLElement>('[data-pkc-field="crumb-move"]');
    expect(move, '編集中に押せる口が消えた(この test が何も見ていない)').not.toBeNull();
    move!.click();
    await tick();
    // ⚠ **窓すら開かない**(開いてから断ると、選ばせておいて捨てることになる)
    expect(pickRows(), '編集中なのに入れ先の窓が開いた').toBeNull();
    expect(d.getState().error ?? '', '編集中に黙って捨てた').toContain('編集を保存するか');
    // 🔴 **動いていないのに画面だけ移動する**を作らない
    //    ⚠ この台は f1 の中に居るので、現在地は f1 の**まま**が正しい
    expect(d.getState().scopeLid, '動いていないのに現在地だけ動いた').toBe('f1');
    expect(
      getStructuralChildren('f1', d.getState().entryMetas, d.getState().relations),
    ).toHaveLength(0);
  });
});

describe('「もう一度押す」の窓(#240 段①)', () => {
  beforeEach(() => {
    document.body.textContent = '';
  });

  /**
   * 押した時刻(`Event.timeStamp`)を指定してクリックを撃つ。
   * ⚠ 「続けて押したか」は**押した時刻**で測る(`pressedAtOf`)── ハンドラが走った時刻(`Date.now()`)ではない。
   *   unit の 2 回のクリックは同じミリ秒に撃たれるので、時刻を差し替えないと 500ms の窓を 1 度も通らない。
   */
  const clickAt = (el: HTMLElement, at: number): void => {
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'timeStamp', { value: at - performance.timeOrigin });
    el.dispatchEvent(ev);
  };

  it('🔴 間が空いたら「2 回押した」と数えない(席を立って戻ったら入る、を作らない)', () => {
    const { q, d } = setup([meta('f1', 1, 'folder'), meta('n1', 2)], []);
    const row = () => q<HTMLElement>('tbody [data-pkc-entry="f1"]')!;
    const t0 = performance.timeOrigin + 1_000_000;
    clickAt(row(), t0);
    clickAt(row(), t0 + 5_000); // 5 秒後
    expect(d.getState().scopeLid, '5 秒空いたのに「続けて押した」と数えた').toBeNull();
    clickAt(row(), t0 + 5_200); // 続けて押した
    expect(d.getState().scopeLid, '続けて押しても入らない').toBe('f1');
  });

  it('🔴 素早く 2 回押せば、2 回目のハンドラが遅れて走っても入る(押した時刻で測る)', () => {
    /**
     * ⚠ 直す前はハンドラが走った時の `Date.now()` で測っていた ── 1 回目の押しの描き直しでメインが塞がると、
     *   素早い 2 回目でも 500ms を越えて「続けて押した」にならなかった(全量・並列の smoke で実際に落ちた)。
     * 🔑 ここでは**ハンドラの時計を 2 秒進めて**(メインが塞がった後)、**押した時刻は 120ms 差**の 2 回を撃つ。
     */
    const now = vi.spyOn(Date, 'now');
    try {
      const { q, d } = setup([meta('f1', 1, 'folder'), meta('n1', 2)], []);
      const row = () => q<HTMLElement>('tbody [data-pkc-entry="f1"]')!;
      const t0 = performance.timeOrigin + 2_000_000;
      now.mockReturnValue(t0);
      clickAt(row(), t0);
      now.mockReturnValue(t0 + 2_000); // 1 回目の後、メインが 2 秒塞がった
      clickAt(row(), t0 + 120); // 押したのは 120ms 後
      expect(d.getState().scopeLid, '素早く 2 回押したのに、ハンドラが遅れたせいで入らない').toBe('f1');
    } finally {
      now.mockRestore();
    }
  });
});

/**
 * 🔴 **居場所が effect 層まで届いているか**(#258 の着地前レビュー 🔴-2 / ⚠-2)。
 *
 * ⚠ `parent` は **DomainEvent → opts → StorageRequest** と 3 段の optional を渡る ──
 * 途中で落としても **tsc は黙る**。ここが無いと、落とす変異を殺せるのは
 * 実ブラウザ smoke 1 本だけになる。
 */
describe('作成の居場所が worker まで届く(#258)', () => {
  beforeEach(() => {
    document.body.textContent = '';
  });

  it('🔴 1 つの要求に乗って届く(2 手に割れていない)', async () => {
    const { d, persisted, parentCalls } = setup([meta('f1', 1, 'folder')], []);
    d.dispatch({
      type: 'CREATE_ENTRY',
      archetype: 'text',
      lid: 'n9',
      title: 'x',
      parentLid: 'f1',
      relationId: 'r9',
    });
    await tick();
    expect(
      persisted.find((p) => p.lid === 'n9')?.parent,
      '居場所が effect 層で落ちている',
    ).toEqual({ parentLid: 'f1', relationId: 'r9' });
    expect(parentCalls, '2 手に割れている(行を書いてから辺を書いている)').toHaveLength(0);
  });

  it('🔴 相手が旧ビルドなら(名乗らなければ)2 手へ落ちる', async () => {
    /**
     * ⚠ 版が配られても**押したタブしか読み込み直さない**ので、旧ビルドのタブが
     * 本体(holder)のことがある。旧 worker は `parent` を**黙って無視する**ので、
     * 名乗りが無いときは `setEntryParent` で追い撃ちしないと**居場所だけ落ちる**
     * ── 2 手だった頃は書けていたので、これは新しく開く穴である(互換は双方向)。
     */
    document.body.textContent = '';
    const root = document.createElement('div');
    document.body.append(root);
    const d = new Dispatcher();
    const parentCalls: Array<{ lid: string; parentLid: string | null }> = [];
    connectStoreEffects(d, {
      ...stubRevisionOps(),
      getBody: async () => '',
      // 旧 worker の再現 ── `parent` を受け取っても**名乗らない**
      /**
       * ⚠ **題名だけの口**(#178)── 本物は本文に触らない。
       *   だから fake も本文を持たない(触らないものは持たない)。
       */
      renameEntry: async () => stubStamps(),
      replaceAssetRefs: () =>
        Promise.reject(new Error('この test では添付の差し替えを使わない')),
      reorderEntry: async () => stubStamps(),
      persistEntry: async () => stubStamps(),
      deleteEntry: async () => {},
      setEntryParent: async (lid, parentLid) => void parentCalls.push({ lid, parentLid }),
    });
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('f1', 1, 'folder')], relations: [] });
    d.dispatch({
      type: 'CREATE_ENTRY',
      archetype: 'text',
      lid: 'n8',
      title: 'x',
      parentLid: 'f1',
      relationId: 'r8',
    });
    await tick();
    expect(parentCalls, '旧ビルドが本体だと居場所が黙って落ちる').toEqual([
      { lid: 'n8', parentLid: 'f1' },
    ]);
  });
});


/**
 * 🔴 **#1087 の見直し(フォルダの整理)** ── 並べ替えの断り / 上へ・下へを出す条件 /
 * 落としたときの件数 / 光らせない落とし先 / 多重親の輪。
 */
describe('フォルダの整理の見直し(#1087)', () => {
  const METAS = [meta('f1', 1, 'folder'), meta('f2', 2, 'folder'), meta('n1', 3), meta('n2', 4), meta('n3', 5)];

  beforeEach(() => {
    document.body.textContent = '';
  });

  it('🔴 編集中に「下へ動かす」を押すと、理由つきで断る(無音にしない)', async () => {
    const { q, d, nudge, reordered } = setup(METAS, []);
    q<HTMLElement>('tbody [data-pkc-entry="n1"]')!.click();
    d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: '' });
    d.dispatch({ type: 'START_EDIT' });
    expect(d.getState().phase, '前提: 編集中').toBe('editing');
    const down = nudge('down');
    expect(down, '編集中に押せる口が消えた(この test が何も見ていない)').not.toBeNull();
    expect(down!.disabled).toBe(false);
    down!.click();
    await tick();
    expect(d.getState().error ?? '', '編集中に黙って捨てた').toContain('並べ替えてください');
    expect(d.getState().error ?? '').toContain('編集を保存するか');
    expect(reordered).toEqual([]);
  });

  it('対照群: 編集中でなければ「下へ動かす」は効く', async () => {
    const { q, rows, nudge } = setup(METAS, []);
    q<HTMLElement>('tbody [data-pkc-entry="n1"]')!.click();
    nudge('down')!.click();
    await tick();
    expect(rows()).toEqual(['f1', 'f2', 'n2', 'n1', 'n3']);
  });

  it('🔴 表に出ていないノートを選んでいる間は、上へ / 下へを出さない', async () => {
    const { q, d, nudge } = setup(METAS, [rel('r1', 'f1', 'n1')]);
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'n2' }); // ルートのノートを開いてから
    d.dispatch({ type: 'SET_SCOPE', lid: 'f1' }); // 表には n1 だけ(⚠ 依頼 277: 表に無いノートを「開く」と一覧が移るので、開いた後で場所を変える)
    await tick();
    expect(d.getState().selectedLid, '前提:n2 を開いたまま f1 の中に居る').toBe('n2');
    expect(d.getState().scopeLid).toBe('f1');
    expect(q('[data-pkc-field="order-nudge"]'), '表に無いノートの「上へ / 下へ」が出ている').toBeNull();
    expect(nudge('down')).toBeNull();
    // 対照群: 表に出ているノートを選べば出る
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
    await tick();
    expect(q('[data-pkc-field="order-nudge"]'), '表のノートを選んでも出ない(上の null が空振り)').not.toBeNull();
  });

  /** 行に大きさを持たせて、上半分(clientY 102)に落とす。 */
  function dropAbove(row: HTMLElement, dt: ReturnType<typeof dataTransfer>): void {
    Object.defineProperty(row, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 100, bottom: 120, height: 20, left: 0, right: 200, width: 200, x: 0, y: 100 }),
    });
    const e = dragEvent('drop', dt);
    Object.defineProperty(e, 'clientY', { value: 102 });
    row.dispatchEvent(e);
  }

  it('🔴 もう収まっている位置へ落としたら「並べ替えました」と言わない', async () => {
    const { q, status, reordered } = setup(METAS, []);
    // n1 は n2 の直前に居る ── n2 の上半分へ落としても動かない
    dropAbove(q('tbody [data-pkc-entry="n2"]')!, dataTransfer({ [PKC_DRAG]: 'n1' }));
    await tick();
    expect(reordered, '動かないはずが書込が出た(前提が崩れている)').toEqual([]);
    expect(status.filter((t) => t.includes('並べ替えました')), '動いていないのに知らせた').toEqual([]);
  });

  it('🔴 一部だけ動いたら、動いた件数だけ言う', async () => {
    const { q, status, rows } = setup(METAS, []);
    // n1 はもう n2 の直前 / n3 は動く
    dropAbove(q('tbody [data-pkc-entry="n2"]')!, dataTransfer({ [PKC_DRAG]: 'n1 n3' }));
    await tick();
    expect(rows()).toEqual(['f1', 'f2', 'n1', 'n3', 'n2']);
    expect(status.at(-1)).toBe('1 件を並べ替えました');
  });

  describe('掴んだ物の上を通るとき', () => {
    function grab(q: ReturnType<typeof setup>['q'], lid: string) {
      const dt = dataTransfer();
      q<HTMLElement>(`tbody [data-pkc-entry="${lid}"]`)!.dispatchEvent(dragEvent('dragstart', dt));
      return dt;
    }
    const over = (row: HTMLElement, dt: ReturnType<typeof dataTransfer>): Event => {
      const e = dragEvent('dragover', dt);
      row.dispatchEvent(e);
      return e;
    };

    it('🔴 フォルダを自分の上へ持ってきても、落とし先を光らせない', () => {
      const { q } = setup(METAS, []);
      const dt = grab(q, 'f1');
      expect(dt.getData(PKC_DRAG), '前提: f1 を掴んだ').toBe('f1');
      const f1 = q<HTMLElement>('tbody [data-pkc-entry="f1"]')!;
      const e = over(f1, dt);
      expect(f1.hasAttribute('data-pkc-dropping'), '自分の上が光っている').toBe(false);
      expect(e.defaultPrevented, '落とせる顔(preventDefault)をしている').toBe(false);
      // 対照群: 別のフォルダは光る
      const f2 = q<HTMLElement>('tbody [data-pkc-entry="f2"]')!;
      const e2 = over(f2, dt);
      expect(f2.hasAttribute('data-pkc-dropping'), '別のフォルダが光らない(上が空振り)').toBe(true);
      expect(e2.defaultPrevented).toBe(true);
    });

    it('🔴 フォルダを自分の配下の上へ持ってきても光らせない(平らに出している間)', async () => {
      const { q, d } = setup(METAS, [rel('r1', 'f1', 'f2')]);
      d.dispatch({ type: 'SET_ENTRY_FILTER', query: 't-' });
      await tick();
      const f2 = q<HTMLElement>('tbody [data-pkc-entry="f2"]');
      expect(f2, '前提: 語で絞ると入れ子の f2 が平らに出る').not.toBeNull();
      const dt = grab(q, 'f1');
      const e = over(f2!, dt);
      expect(f2!.hasAttribute('data-pkc-dropping'), '配下の上が光っている').toBe(false);
      expect(e.defaultPrevented).toBe(false);
    });

    it('対照群: 掴んだ物が配下でなければ、同じ場面でも光る(ノートを f2 の上へ)', async () => {
      const { q, d } = setup(METAS, [rel('r1', 'f1', 'f2')]);
      d.dispatch({ type: 'SET_ENTRY_FILTER', query: 't-' });
      await tick();
      const dt = grab(q, 'n1');
      const f2 = q<HTMLElement>('tbody [data-pkc-entry="f2"]')!;
      over(f2, dt);
      expect(f2.hasAttribute('data-pkc-dropping')).toBe(true);
    });
  });

  it('🔴 多重親でも輪になる移動は断る(別の親の鎖に自分が居る)', () => {
    // X の親は A と B(正準親は entryOrder 最小の A)。B を X の中へ入れると B → X → B の輪
    const metas = [meta('a', 1, 'folder'), meta('b', 2, 'folder'), meta('x', 3, 'folder')];
    const s0 = READY(metas, [rel('r1', 'a', 'x'), rel('r2', 'b', 'x')]);
    const r = reduce(s0, { type: 'SET_ENTRY_PARENT', lid: 'b', parentLid: 'x', relationId: 'n' });
    expect(r.state, '多重親の別の鎖を辿らずに通った').toBe(s0);
    expect(r.events).toEqual([]);
    // 対照群: 輪にならない移動(無関係なフォルダ z を x の中へ)は通る
    const s1 = READY([...metas, meta('z', 4, 'folder')], [rel('r1', 'a', 'x'), rel('r2', 'b', 'x')]);
    const ok = reduce(s1, { type: 'SET_ENTRY_PARENT', lid: 'z', parentLid: 'x', relationId: 'n' });
    expect(ok.events.length, '輪にならない移動まで断っている').toBeGreaterThan(0);
  });
});
