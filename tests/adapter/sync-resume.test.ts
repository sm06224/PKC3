/** @vitest-environment happy-dom */
/**
 * 🔴 **画面に戻ったときの同期の合図**(#2146 段 1)── `watchSyncResume`。
 * 1. 見えるようになった `visibilitychange` で 1 度呼ぶ(隠れたときは呼ばない)
 * 2. 🔴 戻る・進むのキャッシュ / iPhone の PWA の復帰(`pageshow` の `persisted`)でも呼ぶ ── `visibilitychange` を飛ばす復帰の穴
 * 3. 素の読み込みの `pageshow`(`persisted` が偽)・隠れたままの `pageshow` は呼ばない(起動の回と重ねない)
 * 4. 外したら、どちらの合図でも呼ばない
 */
import { describe, expect, it } from 'vitest';
import { watchSyncResume } from '../../src/adapter/platform/sync-folder';

function fakeDoc(state: string): EventTarget & { visibilityState: string } {
  const t = new EventTarget() as EventTarget & { visibilityState: string };
  t.visibilityState = state;
  return t;
}
function pageshow(persisted: boolean): Event {
  const ev = new Event('pageshow');
  Object.defineProperty(ev, 'persisted', { value: persisted });
  return ev;
}

describe('watchSyncResume', () => {
  it('visibilitychange(見えた)で呼び、隠れたときは呼ばない', () => {
    const win = new EventTarget();
    const doc = fakeDoc('hidden');
    let n = 0;
    watchSyncResume(win, doc, () => void n++);
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(n).toBe(0);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(n).toBe(1);
  });

  it('🔴 pageshow(persisted)で呼ぶ ── visibilitychange を飛ばす復帰', () => {
    const win = new EventTarget();
    const doc = fakeDoc('visible');
    let n = 0;
    watchSyncResume(win, doc, () => void n++);
    win.dispatchEvent(pageshow(true));
    expect(n).toBe(1);
  });

  it('素の読み込みの pageshow・隠れたままの pageshow は呼ばない', () => {
    const win = new EventTarget();
    const doc = fakeDoc('visible');
    let n = 0;
    watchSyncResume(win, doc, () => void n++);
    win.dispatchEvent(pageshow(false));
    doc.visibilityState = 'hidden';
    win.dispatchEvent(pageshow(true));
    expect(n).toBe(0);
  });

  it('外したら呼ばない', () => {
    const win = new EventTarget();
    const doc = fakeDoc('visible');
    let n = 0;
    const off = watchSyncResume(win, doc, () => void n++);
    off();
    win.dispatchEvent(pageshow(true));
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(n).toBe(0);
  });

  it('本物の window / document でも張れる(pageshow を window に張る)', () => {
    let n = 0;
    const off = watchSyncResume(window, document, () => void n++);
    window.dispatchEvent(pageshow(true));
    off();
    expect(n).toBe(document.visibilityState === 'visible' ? 1 : 0);
  });
});
