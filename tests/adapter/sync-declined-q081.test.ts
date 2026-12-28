/** @vitest-environment node */
/**
 * 🔴 **取り込みをやめた時の知らせは、どの確認で止まったかを頭に書く**(#2390 / 外部レビュー Q-081)。
 * ミュゼさんの画面(各 1 回): 1 つ目の確認で止めても 2 つ目で止めても「取り込みをやめました」で始まり、違いは末尾の括弧だけだった。
 * 見る物: 「同じ物かどうか」で止めた / 「内容」で止めた で頭の字が違う / どちらもノートは変わっていない。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { exportSyncDiff, importSyncDiff, SYNC_DECLINED_PAIR, SYNC_DECLINED_REGEN, SYNC_DECLINED_REVIEW } from '../../src/adapter/ui/actions/sync-diff';
import { spawnDevice, type SyncDevice } from '../helpers/sync-device';

const devices: SyncDevice[] = [];
async function dev(name: string): Promise<SyncDevice> {
  const d = await spawnDevice(name);
  devices.push(d);
  await d.setEnabled(true);
  return d;
}
afterEach(async () => {
  for (const d of devices.splice(0)) await d.close().catch(() => undefined);
});
const live = async (d: SyncDevice) => (await d.request({ op: 'listEntryMetas', cid: d.cid })).map((m) => m.lid).sort();

/** `answers` の順に確認へ答えて取り込み、出た知らせを返す。 */
async function importAnswering(a: SyncDevice, b: SyncDevice, answers: boolean[]): Promise<string[]> {
  a.lastDiff = null;
  await exportSyncDiff(a.deps());
  const notes: string[] = [];
  let i = 0;
  await importSyncDiff(
    b.deps({
      confirmAction: async (m) => {
        b.confirms.push(m);
        return answers[i++] ?? true;
      },
      notify: (m: string) => void notes.push(m),
    }),
    a.lastDiff!.blob,
    a.lastDiff!.name,
  );
  return notes;
}

describe('#2390 取り込みをやめた時の知らせ(Q-081)', () => {
  it('🔴 「同じ物かどうか」で止めた時と「内容」で止めた時で、頭の字が違う', async () => {
    const a = await dev('A');
    const b = await dev('B');
    await a.put('n1', '題', '本文');
    const first = await importAnswering(a, b, [false]);
    expect(b.confirms[0], '前提: 1 つ目が同じ物かどうかの確認でない').toContain('同じ物として取り込みますか');
    expect(first, '1 つ目で止めた知らせ').toContain(SYNC_DECLINED_PAIR);
    expect(await live(b), 'やめたのにノートが入った').toEqual([]);
    const second = await importAnswering(a, b, [true, false]);
    expect(b.confirms.length, '前提: 2 つ目の確認まで進んでいない').toBeGreaterThanOrEqual(3);
    expect(second, '2 つ目で止めた知らせ').toContain(SYNC_DECLINED_REVIEW);
    expect(await live(b), 'やめたのにノートが入った').toEqual([]);
    // 頭で見分けられる(末尾の括弧だけの違いにしない)
    for (const t of [SYNC_DECLINED_PAIR, SYNC_DECLINED_REVIEW, SYNC_DECLINED_REGEN]) expect(t).toMatch(/確認で、取り込みをやめました\(ノートは変わっていません\)$/);
    expect(new Set([SYNC_DECLINED_PAIR, SYNC_DECLINED_REVIEW, SYNC_DECLINED_REGEN].map((t) => t.split('確認で')[0])).size).toBe(3);
  });
});
