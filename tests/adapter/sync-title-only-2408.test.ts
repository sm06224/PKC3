/**
 * 🔴 **同期で相手が題名だけ変えたノートは「前の本文は履歴に残っています」と言わない**(#2408 / 外部レビュー Q-088)。
 *
 * 直す前は、相手が題名だけ(本文はそのまま)変えたノートを取り込んでも「相手の版に置き換えたノート: 1 件(前の本文は履歴に
 * 残っています)」と出たが、本文が変わらないので版は積まれず、履歴を開いても無かった(部品 1 回、端末 2 台)。
 * 見る物: 題名だけの物は別の行に出る / 対照: 本文も変えた物は今までどおり「前の本文は履歴に残っています」。
 * ⚠ 同期のファイルの形・保存の形は変えない(保存の worker が、本文が同じだった物を返すだけ)。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { exportSyncDiff, importSyncDiff } from '../../src/adapter/ui/actions/sync-diff';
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

async function send(from: SyncDevice, to: SyncDevice): Promise<void> {
  from.lastDiff = null;
  await exportSyncDiff(from.deps(), {});
  expect(from.failures, '書き出しが失敗した').toEqual([]);
  expect(from.lastDiff, '差分ファイルが出ていない').not.toBeNull();
  const r = await importSyncDiff(to.deps(), from.lastDiff!.blob, from.lastDiff!.name);
  expect(to.failures, '取り込みが失敗した').toEqual([]);
  expect(r.ok).toBe(true);
}
const lastReport = (d: SyncDevice): string => (d.reports[d.reports.length - 1] ?? []).join('\n');

describe('#2408 題名だけ変わったノートの結果の字', () => {
  it('🔴 題名だけ変えた物は「前の本文は履歴に残っています」と言わず、別の行に出る', async () => {
    const a = await dev('A');
    const b = await dev('B');
    await a.put('n1', '前の題名', '同じ本文');
    await a.put('n2', '本文も変わる', '初稿');
    await send(a, b);
    await a.put('n1', '新しい題名', '同じ本文');
    await a.put('n2', '本文も変わる', '二稿');
    await send(a, b);
    const rep = lastReport(b);
    expect(rep, '本文が変わった物まで消えた').toContain('相手の版に置き換えたノート: 1 件(前の本文は履歴に残っています)');
    expect(rep, '題名だけの物が別の行に出ない').toContain('題名や種類だけ相手に合わせたノート: 1 件(本文はそのままです)');
    // 事実の確かめ: 題名だけの物は版が積まれていない / 本文が変わった物は積まれている
    expect((await b.request({ op: 'listRevisionMetas', cid: b.cid, entryLid: 'n1' })).length).toBe(0);
    expect((await b.request({ op: 'listRevisionMetas', cid: b.cid, entryLid: 'n2' })).length).toBeGreaterThan(0);
  });

  it('対照: 題名だけの物が無ければ、その行は出ない', async () => {
    const a = await dev('A');
    const b = await dev('B');
    await a.put('m1', '題名', '初稿');
    await send(a, b);
    await a.put('m1', '題名', '二稿');
    await send(a, b);
    const rep = lastReport(b);
    expect(rep).toContain('相手の版に置き換えたノート: 1 件(前の本文は履歴に残っています)');
    expect(rep).not.toContain('題名や種類だけ');
  });
});
