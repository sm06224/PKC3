/**
 * 🔴 **改名のリンクの書き換えの 2 つの穴**(保存側は実物。外部レビュー Q-086・Q-087)。
 *
 * - #2406(Q-086): 前の題名(新しい題名)のノートがほかにも在ると、ほかのノートの `[[題名]]` は書き換えない(どれを指すか決められない)。
 *   直す前はそれを返さなかったので、知らせが出ず、古い題名のまま残ったリンクに気づけなかった(部品 1 回)。
 *   見る物: 書き換えないこと(今までどおり)と、書き換えなかったノートの数・理由を返すこと / 対照: 同じ題名が無ければ書き換え、何も返さない。
 * - #2407(Q-087): 改名のたびにリンクしているノートへ 1 版積んだので、100 回変えるとそのノートのいちばん古い版が押し出された。
 *   見る物: 続けてリンクの字だけを書き換えた時は版が増えず、最初の字の版が残る / 対照: 間に人の編集があれば今までどおり積む。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { ResultMap, StorageRequest, StorageResponse } from '../../src/adapter/platform/storage/protocol';
import type { EntryUpsert } from '../../src/adapter/platform/storage/schema';

type Op = StorageRequest['op'];
const pending = new Map<number, (resp: StorageResponse) => void>();
let seq = 0;
const workerSelf: { onmessage: ((ev: { data: { id: number; req: StorageRequest } }) => void) | null } = { onmessage: null };

function request<O extends Op>(req: Extract<StorageRequest, { op: O }>): Promise<ResultMap[O]> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (resp) => (resp.ok ? resolve(resp.result as ResultMap[O]) : reject(new Error(resp.error))));
    workerSelf.onmessage!({ data: { id, req } });
  });
}

const CID = 'c-rename-2406';

const put = (lid: string, title: string, body: string, order: number, checkpoint = false, over: Partial<EntryUpsert> = {}) =>
  request({
    op: 'upsertEntry',
    cid: CID,
    entry: { lid, title, archetype: 'text', body, entryOrder: order, status: null, date: null, archived: false, ...over },
    checkpoint,
  });

const bodyOf = (lid: string): Promise<string | null> => request({ op: 'getBody', cid: CID, lid });

/** 画面の改名と同じ 2 手(題名を書き、ほかのノートのリンクの字を書き換える)。 */
async function rename(lid: string, from: string, to: string): Promise<ResultMap['renameLinkTexts']> {
  await request({ op: 'renameEntry', cid: CID, lid, title: to });
  return request({ op: 'renameLinkTexts', cid: CID, lid, oldTitle: from, newTitle: to, skipLids: [], onlyIfTitle: to });
}

const revisions = (lid: string) => request({ op: 'listRevisionMetas', cid: CID, entryLid: lid });

beforeAll(async () => {
  (globalThis as unknown as Record<string, unknown>).self = workerSelf;
  (globalThis as unknown as Record<string, unknown>).postMessage = (msg: StorageResponse) => {
    const cb = pending.get(msg.id);
    pending.delete(msg.id);
    cb?.(msg);
  };
  await import('../../src/adapter/platform/storage/storage-worker');
  await request({ op: 'init', dbName: 'unit-test-rename-2406' });
  await request({ op: 'openContainer', cid: CID, title: 'rename-2406' });
}, 30_000);

describe('#2406 書き換えなかった [[題名]] を返す', () => {
  it('🔴 前の題名を別のノートが使っていると、題名を戻しても書き換えず、その数と理由を返す', async () => {
    await put('a', '旧題', 'A の本文\n', 1);
    await put('k', 'リンク元', '[[旧題]] と [旧題](entry:a)\n', 2);
    const first = await rename('a', '旧題', '新題');
    expect(first.kept, '前提: 同じ題名が無い時は何も残さない').toBeUndefined();
    expect(await bodyOf('k')).toBe('[[新題]] と [新題](entry:a)\n');
    await put('b', '旧題', 'B の本文\n', 3);
    const back = await rename('a', '新題', '旧題');
    // 書き換えない(書き換えると B を指す)── 番号のリンクは今までどおり書き換える
    expect(await bodyOf('k')).toBe('[[新題]] と [旧題](entry:a)\n');
    expect(back.kept, '書き換えなかった [[ ]] を返さない(知らせが出ない)').toEqual({ notes: 1, reason: 'same-title' });
  });

  it('🔴 #2410 同じ題名の 2 件の片方を変えた時は、リンクがもう 1 件を指すことを理由で分けて返す', async () => {
    await put('t1', '双子', 'T1\n', 6);
    await put('t2', '双子', 'T2\n', 7);
    await put('k3', 'リンク元3', '[[双子]]\n', 8);
    const r = await rename('t1', '双子', '別名');
    expect(await bodyOf('k3'), '書き換えない(今までどおり)').toBe('[[双子]]\n');
    expect(r.kept, '直す前は「新しい題名が重なった時」と同じ理由で、残った姿が分からなかった').toEqual({ notes: 1, reason: 'old-title-shared' });
  });

  it('対照: 同じ題名のノートが無ければ [[ ]] も戻し、何も返さない', async () => {
    await put('a2', '旧題2', 'A2\n', 4);
    await put('k2', 'リンク元2', '[[旧題2]]\n', 5);
    await rename('a2', '旧題2', '新題2');
    const back = await rename('a2', '新題2', '旧題2');
    expect(await bodyOf('k2')).toBe('[[旧題2]]\n');
    expect(back.kept).toBeUndefined();
  });

  it('🔴 新しい題名が [[ ]] に書けない時も、書き換えなかった数を返す', async () => {
    await put('a3', '書ける題', 'A3\n', 6);
    await put('k3', 'リンク元3', '[[書ける題]]\n', 7);
    const r = await rename('a3', '書ける題', '書けない]]題');
    expect(await bodyOf('k3')).toBe('[[書ける題]]\n');
    expect(r.kept).toEqual({ notes: 1, reason: 'unwritable' });
  });

});

describe('#2407 続けてリンクの字だけを書き換えた時は版をまとめる', () => {
  it('🔴 題名を 100 回変えても、リンクしているノートの最初の字の版が残る', async () => {
    await put('t', 'T0', 'T\n', 10);
    await put('l', 'L', '最初の字 [[T0]]\n', 11);
    await put('l', 'L', '直した字 [[T0]]\n', 11, true); // 人の編集を 1 回(最初の字が版になる)
    const before = await revisions('l');
    expect(before.length, '前提: 人の編集で 1 版').toBe(1);
    let title = 'T0';
    for (let i = 1; i <= 100; i++) {
      const next = i % 2 === 0 ? 'T0' : 'T1';
      await rename('t', title, next);
      title = next;
    }
    const after = await revisions('l');
    expect(after.length, '改名のたびに版が増えた').toBeLessThanOrEqual(2);
    const bodies = await Promise.all(after.map((r) => request({ op: 'getRevision', cid: CID, id: r.id })));
    expect(bodies.map((b) => b?.body), '最初の字の版が押し出された').toContain('最初の字 [[T0]]\n');
    expect(bodies.map((b) => b?.body), '人の編集の後・書き換えの前の字が残っていない').toContain('直した字 [[T0]]\n');
    expect(await bodyOf('l')).toBe(`直した字 [[${title}]]\n`);
  });

  it('対照: 間に人の編集があれば、今までどおり 1 版積む', async () => {
    await put('t2', 'U0', 'U\n', 20);
    await put('l2', 'L2', '一 [[U0]]\n', 21);
    await rename('t2', 'U0', 'U1');
    const one = (await revisions('l2')).length;
    await put('l2', 'L2', '二 [[U1]]\n', 21, true);
    const two = (await revisions('l2')).length;
    await rename('t2', 'U1', 'U2');
    const three = (await revisions('l2')).length;
    expect(one).toBe(1);
    expect(two).toBe(2);
    expect(three, '人の編集の後の書き換えで版が積まれない(人の字が戻せない)').toBe(3);
    const bodies = await Promise.all((await revisions('l2')).map((r) => request({ op: 'getRevision', cid: CID, id: r.id })));
    expect(bodies.map((b) => b?.body)).toEqual(expect.arrayContaining(['一 [[U0]]\n', '二 [[U1]]\n']));
  });
});

describe('#2414 改名でリンクの行き先が入れ替わる数を返す(Q-090)', () => {
  it('🔴 新しい題名のノートが既に在り、変えた方が上に来ると、[[新題]] がこれから開く先が変わった数を返す', async () => {
    await put('x1', '別件', 'X1\n', 30);
    await put('x2', '行き先', 'X2\n', 31);
    await put('xk', 'リンク元X', '[[行き先]]\n', 32);
    const r = await rename('x1', '別件', '行き先');
    expect(await bodyOf('xk'), '字は書き換えない').toBe('[[行き先]]\n');
    expect(r.takeover, '直す前は何も返さず、知らせが出なかった').toEqual({ notes: 1 });
  });

  it('対照: 変えた方が下に来る(前と同じノートを開く)時は返さない', async () => {
    await put('y1', '行き先Y', 'Y1\n', 40);
    await put('y2', '別件Y', 'Y2\n', 41);
    await put('yk', 'リンク元Y', '[[行き先Y]]\n', 42);
    const r = await rename('y2', '別件Y', '行き先Y');
    expect(r.takeover).toBeUndefined();
  });
});

describe('#2413 ゴミ箱へ移しても同じ題名のほかのノートを開く参照元を返す(Q-091)', () => {
  it('🔴 題名だけで指していて、同じ題名のノートが残る参照元を titleOnly に入れる(番号で指す物は入れない)', async () => {
    await put('z1', '双子Z', 'Z1\n', 50);
    await put('z2', '双子Z', 'Z2\n', 51);
    await put('zk1', 'リンク元Z1', '[[双子Z]]\n', 52);
    await put('zk2', 'リンク元Z2', '[双子Z](entry:z1)\n', 53);
    const r = await request({ op: 'findBacklinks', cid: CID, lid: 'z1' });
    expect([...r.lids].sort()).toEqual(['zk1', 'zk2']);
    expect(r.titleOnly, '直す前は見分けを返さず、全部「開けません」と言った').toEqual(['zk1']);
  });

  it('対照: 同じ題名のノートが残らなければ titleOnly を返さない', async () => {
    await put('w1', '一人W', 'W1\n', 60);
    await put('wk', 'リンク元W', '[[一人W]]\n', 61);
    const r = await request({ op: 'findBacklinks', cid: CID, lid: 'w1' });
    expect(r.lids).toEqual(['wk']);
    expect(r.titleOnly).toBeUndefined();
  });
});
