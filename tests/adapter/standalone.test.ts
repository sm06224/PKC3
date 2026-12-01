/** @vitest-environment happy-dom */
/**
 * アプリとして開いているか(PWA)の印(A1)── 判定は `isInstalledApp` の 1 本(standalone / minimal-ui / window-controls-overlay /
 * iOS のホーム画面)。表示の形が変わったら付け直し、外したら聞かない。
 */
import { describe, expect, it } from 'vitest';
import {
  installIosPwaTopPad,
  installStandalone,
  iosPwaTopPadOn,
  IOS_PWA_TOP_PAD_ATTR,
  IOS_STANDALONE_ATTR,
  STANDALONE_ATTR,
} from '../../src/adapter/ui/render/standalone';
import { INSTALLED_MODES, isIosStandalone } from '../../src/adapter/platform/installed-app';

function fakeWin() {
  const listeners = new Map<string, Set<() => void>>();
  const asked: string[] = [];
  const win = {
    matchMedia: (q: string) => {
      asked.push(q);
      const set = listeners.get(q) ?? new Set<() => void>();
      listeners.set(q, set);
      return { matches: false, addEventListener: (_t: string, f: () => void) => set.add(f), removeEventListener: (_t: string, f: () => void) => set.delete(f) } as unknown as MediaQueryList;
    },
  };
  const fire = (q: string) => listeners.get(q)?.forEach((f) => f());
  const count = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
  return { win, fire, asked, count };
}

describe('installStandalone', () => {
  it('印は isInstalledApp の答え / どの表示の形が変わっても付け直す / 外すと聞かない', () => {
    const { win, fire, asked, count } = fakeWin();
    let installed = true;
    const off = installStandalone(document, win, () => installed);
    expect(document.documentElement.hasAttribute(STANDALONE_ATTR)).toBe(true);
    expect(asked).toEqual(INSTALLED_MODES.map((m) => `(display-mode: ${m})`));
    installed = false;
    fire('(display-mode: minimal-ui)');
    expect(document.documentElement.hasAttribute(STANDALONE_ATTR)).toBe(false);
    expect(count()).toBe(3);
    off();
    expect(count(), '外しても聞いている').toBe(0);
  });
});

describe('iOS のホーム画面の PWA の上端の逃げ幅(#2141)', () => {
  it('isIosStandalone: navigator.standalone === true だけが真(Android/PC の PWA = undefined、Safari のタブ = false)', () => {
    const nav = navigator as { standalone?: boolean };
    const had = Object.getOwnPropertyDescriptor(nav, 'standalone');
    try {
      for (const [v, want] of [[true, true], [false, false], [undefined, false]] as const) {
        Object.defineProperty(nav, 'standalone', { value: v, configurable: true });
        expect(isIosStandalone(), String(v)).toBe(want);
      }
      // ⚠ Android / PC の PWA は display-mode だけが立つ ── isInstalledApp は真だが iOS ではない
      Object.defineProperty(nav, 'standalone', { value: undefined, configurable: true });
      expect(isIosStandalone()).toBe(false);
    } finally {
      if (had) Object.defineProperty(nav, 'standalone', had);
      else delete nav.standalone;
    }
  });

  it('iosPwaTopPadOn: 3 つ(iOS の PWA・縦向き・スマホ用画面)がすべて真のときだけ', () => {
    for (const ios of [true, false])
      for (const portrait of [true, false])
        for (const phone of [true, false])
          expect(iosPwaTopPadOn({ ios, portrait, phone }), `${ios}/${portrait}/${phone}`).toBe(ios && portrait && phone);
  });

  /** 画面の寸法から、向き(縦 = 高さ ≥ 幅)と PhoneLayout の印(幅 ≤ 720 か 高さ ≤ 480 → phone / ≤ 1100 → tablet)を作る。 */
  function setup(w: number, h: number, ios: boolean) {
    document.body.innerHTML = '';
    const html = document.documentElement;
    html.removeAttribute(IOS_STANDALONE_ATTR);
    html.removeAttribute(IOS_PWA_TOP_PAD_ATTR);
    const shell = document.createElement('div');
    shell.setAttribute('data-pkc-region', 'shell');
    document.body.append(shell);
    const listeners = new Set<() => void>();
    const size = { w, h };
    const layoutOf = () => (size.w <= 720 || size.h <= 480 ? 'phone' : size.w <= 1100 ? 'tablet' : null);
    const paint = () => {
      const l = layoutOf();
      if (l) shell.setAttribute('data-pkc-layout', l);
      else shell.removeAttribute('data-pkc-layout');
    };
    paint();
    const win = {
      matchMedia: (q: string) => {
        expect(q).toBe('(orientation: portrait)');
        return {
          get matches() {
            return size.h >= size.w;
          },
          addEventListener: (_t: string, f: () => void) => listeners.add(f),
          removeEventListener: (_t: string, f: () => void) => listeners.delete(f),
        } as unknown as MediaQueryList;
      },
    };
    let isIos = ios;
    const off = installIosPwaTopPad(document, win, () => isIos);
    const rotate = async (nw: number, nh: number) => {
      size.w = nw;
      size.h = nh;
      paint(); // PhoneLayout が描き直す
      listeners.forEach((f) => f()); // 向きの change
      await Promise.resolve();
    };
    return { off, rotate, listeners, setIos: (v: boolean) => (isIos = v), shell };
  }
  const pad = () => document.documentElement.hasAttribute(IOS_PWA_TOP_PAD_ATTR);
  const iosMark = () => document.documentElement.hasAttribute(IOS_STANDALONE_ATTR);

  it('🔴 縦向きスマホ(390×844)+ iOS の PWA のときだけ印が付き、横向き 844×390・タブレット 950・PC 1280 では付かない', async () => {
    const t = setup(390, 844, true);
    expect(iosMark()).toBe(true);
    expect(pad(), '縦向きスマホで付かない').toBe(true);
    await t.rotate(844, 390);
    expect(t.shell.getAttribute('data-pkc-layout'), '横向きもスマホ用画面(空振り防止)').toBe('phone');
    expect(pad(), '横向きで付いた').toBe(false);
    expect(iosMark()).toBe(true);
    await t.rotate(390, 844);
    expect(pad(), '縦へ戻して付かない').toBe(true);
    await t.rotate(950, 1300);
    expect(t.shell.getAttribute('data-pkc-layout')).toBe('tablet');
    expect(pad(), 'タブレット(縦向き)で付いた').toBe(false);
    await t.rotate(1280, 800);
    expect(pad(), 'PC で付いた').toBe(false);
    t.off();
    expect(t.listeners.size, '外しても向きを聞いている').toBe(0);
  });

  it('🔴 Safari のタブ・Android/PC の PWA(iOS の PWA でない)では、縦向きスマホでも印は 2 つとも付かない', async () => {
    const t = setup(390, 844, false);
    expect(iosMark()).toBe(false);
    expect(pad()).toBe(false);
    await t.rotate(844, 390);
    await t.rotate(390, 844);
    expect(pad()).toBe(false);
    t.off();
  });

  it('🔴 スマホ用画面の出入り(shell の印の書き換え)だけでも付け直す', async () => {
    const t = setup(390, 844, true);
    expect(pad()).toBe(true);
    t.shell.removeAttribute('data-pkc-layout');
    await new Promise((r) => setTimeout(r, 0));
    expect(pad(), 'スマホ用画面を出たのに残った').toBe(false);
    t.shell.setAttribute('data-pkc-layout', 'phone');
    await new Promise((r) => setTimeout(r, 0));
    expect(pad()).toBe(true);
    t.off();
    t.shell.removeAttribute('data-pkc-layout');
    await new Promise((r) => setTimeout(r, 0));
    expect(pad(), '外したあとも付け直している').toBe(true);
  });
});
