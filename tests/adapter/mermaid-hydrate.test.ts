/** @vitest-environment happy-dom */
/**
 * P8 段⑪: **図の面倒を見る根を、まとめて受ける**。
 *
 * 🔴 差分反映は「新しく入った要素」を**何個も**渡してくる。1 個ずつ呼ぶと
 *  - 要素の数だけ観測器(IntersectionObserver)と先読みループができる
 *  - **2 個目以降の根にある図が拾われない**実装でも、1 個だけの test なら緑になる
 *
 * ⚠ 観測点は「描けたか」ではなく「**観測を始めたか**」── 実際の焼き上げは
 * mermaid の読み込みが要るので、ここでは配線だけを見る。
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import {
  hydrateAllNow,
  hydrateDiagrams,
  hydrateMermaid,
  MERMAID_KIND,
  type DiagramKind,
  type MermaidScope,
} from '../../src/adapter/ui/render/mermaid-hydrate';
import {
  DeviceRenderError,
  DiagramTooLargeError,
  renderToPng,
} from '../../src/adapter/ui/render/mermaid-raster';
import {
  noteTyping,
  resetTyping,
  TYPING_QUIET_MS,
  typingQuietIn,
} from '../../src/adapter/ui/render/typing-gate';

// 🔑 焼く所は差す ── ここで見たいのは**いつ焼き直すか**であって、絵ではない。
// ⚠ `cacheKey` は**本物を通す**(段㉘)── 焼き直しの要否は鍵の一致で決めるので、
//    ここを偽物にすると「鍵が同じなら焼かない」という当の振る舞いを test 側が
//    決めてしまう(stub が実装より正しいとバグが隠れる、という規律)。
vi.mock('../../src/adapter/ui/render/mermaid-raster', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/adapter/ui/render/mermaid-raster')>();
  return {
    cacheKey: real.cacheKey,
    DeviceRenderError: real.DeviceRenderError,
    DiagramTooLargeError: real.DiagramTooLargeError,
    renderToPng: vi.fn(async () => ({
      png: new Blob(['png'], { type: 'image/png' }),
      cssWidth: 320,
    })),
    readPalette: () => ({
      bg: '#fff',
      alt: '#eee',
      fg: '#000',
      line: '#666',
      border: '#ccc',
      accent: '#080',
      dark: false,
    }),
  };
});

const observed: Element[] = [];
let disconnected = 0;
/** 器 → 「見えた」を起こす手。 */
let fire: ((els: Element[]) => void) | null = null;

class FakeIO {
  constructor(cb: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
    fire = (els) => cb(els.map((target) => ({ target, isIntersecting: true })));
  }
  observe(el: Element): void {
    observed.push(el);
  }
  unobserve(): void {}
  disconnect(): void {
    disconnected += 1;
  }
}

/** 器の親を観る `ResizeObserver`(段㉘)。「幅が変わった」を起こす手を持つ。 */
const roObserved: Element[] = [];
let roDisconnected = 0;
let fireResize: (() => void) | null = null;
class FakeRO {
  constructor(cb: () => void) {
    fireResize = cb;
  }
  observe(el: Element): void {
    roObserved.push(el);
  }
  disconnect(): void {
    roDisconnected += 1;
  }
}

/** dpr の問い(段㉘)。外れたことを起こす手を持つ。 */
let fireDpr: (() => void) | null = null;
let mqRemoved = 0;
function installMatchMedia(): void {
  vi.stubGlobal('matchMedia', (q: string) => ({
    media: q,
    matches: true,
    addEventListener: (_t: string, cb: () => void) => {
      fireDpr = cb;
    },
    removeEventListener: () => {
      mqRemoved += 1;
    },
  }));
}

/** 器の親の見かけの幅を決める(happy-dom は実レイアウトを持たない)。 */
function setPaneWidth(host: Element, px: number): void {
  Object.defineProperty(host.parentElement!, 'clientWidth', {
    value: px,
    configurable: true,
  });
}

beforeEach(() => {
  observed.length = 0;
  disconnected = 0;
  fire = null;
  roObserved.length = 0;
  roDisconnected = 0;
  fireResize = null;
  fireDpr = null;
  mqRemoved = 0;
  vi.mocked(renderToPng).mockClear();
  document.documentElement.setAttribute('data-pkc-theme', 'light');
  vi.stubGlobal('IntersectionObserver', FakeIO);
  vi.stubGlobal('ResizeObserver', FakeRO);
  vi.stubGlobal('devicePixelRatio', 1);
  installMatchMedia();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** 器 1 個を含む塊(実際の markup と同じ入れ子)。 */
function block(src: string): HTMLElement {
  const outer = document.createElement('div');
  outer.className = 'pkc-md-block';
  const slot = document.createElement('div');
  slot.className = 'pkc-render-slot';
  const host = document.createElement('div');
  host.setAttribute('data-pkc-mermaid-src', src);
  slot.append(host);
  outer.append(slot);
  return outer;
}

describe('図の hydrate', () => {
  it('1 つの根の中の器を観測する', () => {
    const scope = hydrateMermaid(block('graph TD\n A-->B'));
    expect(observed).toHaveLength(1);
    scope.dispose();
    expect(disconnected).toBe(1);
  });

  it('🔴 **複数の根**を渡したら全部の器を観測する', () => {
    // ⚠ ここが本丸 ── 先頭の根しか見ない実装だと、差分で入った 2 個目以降の図が
    // **永久に描かれない**(白いままで、例外も出ない)
    const plain = document.createElement('p');
    const scope = hydrateMermaid([plain, block('a'), block('b')]);
    expect(observed, '2 個目以降の根にある図を拾っていない').toHaveLength(2);
    // ⚠ 観測器は**1 本**(根の数だけ作らない)
    scope.dispose();
    expect(disconnected).toBe(1);
  });

  it('⚠ 根そのものが器でも拾う(`querySelectorAll` は自分を含まない)', () => {
    const host = document.createElement('div');
    host.setAttribute('data-pkc-mermaid-src', 'x');
    // ⚠ 畳む ── 畳み忘れると**配色の観測器がこの file に残り**、後続の test が
    //    「観測器が新しく作られない」を誤って観測する(実際に踏んだ)
    hydrateMermaid([host]).dispose();
    expect(observed).toHaveLength(1);
  });

  it('図が無ければ観測器を作らない(空の後始末が返る)', () => {
    const scope = hydrateMermaid([document.createElement('p')]);
    expect(observed).toHaveLength(0);
    scope.dispose();
    expect(disconnected, '器が無いのに観測器を作った').toBe(0);
  });
});

/**
 * P8 段⑬: 🔴 **配色を変えたら焼き直す**。
 *
 * 🔴 直す前の実測(preview ビルド):ダークにしても `<img src>` が変わらず、
 * 平均輝度 231.2 のまま ── `docs/manual.md` の「配色を変えると焼き直します」は
 * 嘘だった。鍵にテーマが入っていても、**焼き直しを起こす者がいなかった**。
 *
 * ⚠ 観測点は「`<img>` が在るか」ではなく「**焼く関数が呼び直されたか**」と
 * 「**前の URL を返したか**」── 下流の見た目だけ見ると、たまたま同じ絵でも通る。
 */
describe('配色を変えたときの焼き直し(P8 段⑬)', () => {
  const created: string[] = [];
  const revoked: string[] = [];

  beforeEach(() => {
    created.length = 0;
    revoked.length = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const u = `blob:m${created.length}`;
      created.push(u);
      return u;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => void revoked.push(u));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** MutationObserver は非同期に届く ── 届くまで待つ。 */
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }

  it('🔴 失敗の種類: 端末の都合なら device の印が付き、書き方の間違いには付かない', async () => {
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const scope = hydrateMermaid(b);
    const host = b.querySelector('[data-pkc-mermaid-src]')!;
    // 書き方の間違い(mermaid が投げる普通の Error)
    vi.mocked(renderToPng).mockImplementationOnce(async () => {
      throw new Error('Parse error on line 1');
    });
    fire!([observed[0]!]);
    await settle();
    expect(host.getAttribute('data-pkc-mermaid-state')).toBe('failed');
    expect(host.hasAttribute('data-pkc-mermaid-device'), '書き方の間違いに端末の印が付いた').toBe(false);
    scope.dispose();
    b.remove();

    // 端末の都合(画像にできない / 描く場所が作れない / PNG にできない)
    const b2 = block('graph TD\n C-->D');
    document.body.append(b2);
    const scope2 = hydrateMermaid(b2);
    const host2 = b2.querySelector('[data-pkc-mermaid-src]')!;
    vi.mocked(renderToPng).mockImplementationOnce(async () => {
      throw new DeviceRenderError('図を描く場所が作れません');
    });
    fire!([observed[observed.length - 1]!]);
    await settle();
    expect(host2.getAttribute('data-pkc-mermaid-state')).toBe('failed');
    expect(host2.hasAttribute('data-pkc-mermaid-device')).toBe(true);
    scope2.dispose();
    b2.remove();
  });

  /** 🔴 大きすぎて描けなかったときは too-large の印と、理由そのものの字(#1163 依頼 369)。 */
  it('🔴 大きすぎる図は too-large の印が付き、理由が属性に入る(書き方の間違いには付かない)', async () => {
    const b = block('graph TD\n E-->F');
    document.body.append(b);
    const scope = hydrateMermaid(b);
    const host = b.querySelector('[data-pkc-mermaid-src]')!;
    vi.mocked(renderToPng).mockImplementationOnce(async () => {
      throw new DiagramTooLargeError('図が大きすぎて描けません(線は 500 本、原文は 5 万字まで)');
    });
    fire!([observed[observed.length - 1]!]);
    await settle();
    expect(host.getAttribute('data-pkc-mermaid-state')).toBe('failed');
    expect(host.hasAttribute('data-pkc-mermaid-too-large'), '大きすぎる印が付いていない').toBe(true);
    expect(host.hasAttribute('data-pkc-mermaid-device')).toBe(false);
    expect(host.getAttribute('data-pkc-mermaid-error')).toBe('図が大きすぎて描けません(線は 500 本、原文は 5 万字まで)');
    scope.dispose();
    b.remove();

    // 対照群: ふつうの書き方の間違いには付かない
    const b2 = block('graph TD\n G-->H');
    document.body.append(b2);
    const scope2 = hydrateMermaid(b2);
    const host2 = b2.querySelector('[data-pkc-mermaid-src]')!;
    vi.mocked(renderToPng).mockImplementationOnce(async () => {
      throw new Error('Parse error on line 1');
    });
    fire!([observed[observed.length - 1]!]);
    await settle();
    expect(host2.getAttribute('data-pkc-mermaid-state')).toBe('failed');
    expect(host2.hasAttribute('data-pkc-mermaid-too-large')).toBe(false);
    scope2.dispose();
    b2.remove();
  });

  /**
   * #1467: 焼いている最中は `aria-busy="true"`、終われば(成功でも失敗でも)外す。
   * ⚠ smoke はこの印が**立った時刻**で「打っている間に画面の外の図を焼き始めたか」を判定する ──
   *   立たない / 外れないと、その判定が空振り(0 件)になるか、全部を数えてしまう。
   */
  it('🔴 焼いている間だけ aria-busy が立ち、成功でも失敗でも外れる(#1467)', async () => {
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const scope = hydrateMermaid(b);
    const host = b.querySelector('[data-pkc-mermaid-src]')!;
    expect(host.hasAttribute('aria-busy'), '焼く前から印が立っている').toBe(false);
    let finish!: () => void;
    vi.mocked(renderToPng).mockImplementationOnce(
      () =>
        new Promise((ok) => {
          finish = () => ok({ png: new Blob(['png'], { type: 'image/png' }), cssWidth: 320 });
        }),
    );
    fire!([observed[observed.length - 1]!]);
    await settle();
    expect(host.getAttribute('aria-busy'), '焼いている最中に印が立っていない').toBe('true');
    finish();
    await settle();
    expect(host.getAttribute('data-pkc-mermaid-state')).toBe('ready');
    expect(host.hasAttribute('aria-busy'), '焼き終わっても印が残っている').toBe(false);
    scope.dispose();
    b.remove();

    // 失敗でも外れる(残ると「ずっと書き換わり中」と読み上げられる)
    const b2 = block('graph TD\n C-->D');
    document.body.append(b2);
    const scope2 = hydrateMermaid(b2);
    const host2 = b2.querySelector('[data-pkc-mermaid-src]')!;
    vi.mocked(renderToPng).mockImplementationOnce(async () => {
      throw new Error('Parse error on line 1');
    });
    fire!([observed[observed.length - 1]!]);
    await settle();
    expect(host2.getAttribute('data-pkc-mermaid-state')).toBe('failed');
    expect(host2.hasAttribute('aria-busy'), '失敗しても印が残っている').toBe(false);
    scope2.dispose();
    b2.remove();
  });

  it('🔴 配色を変えると、**焼いた器だけ**焼き直る', async () => {
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const scope = hydrateMermaid(b);
    fire!([observed[0]!]);
    await settle();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);
    expect(b.querySelector('[data-pkc-field="mermaid-image"]')).not.toBeNull();
    const first = vi.mocked(renderToPng).mock.calls[0]![0].theme;

    document.documentElement.setAttribute('data-pkc-theme', 'dark');
    await settle();
    expect(vi.mocked(renderToPng), '配色を変えても焼き直していない').toHaveBeenCalledTimes(2);
    const second = vi.mocked(renderToPng).mock.calls[1]![0].theme;
    // ⚠ **新しい配色で**焼いている(呼び直しただけで前の色を渡すと意味がない)
    expect(first).toBe('light');
    expect(second).toBe('dark');
    // ⚠ 前の URL は返す(焼き直すたびに ObjectURL が積もらない)
    expect(revoked).toEqual([created[0]]);

    scope.dispose();
    b.remove();
  });

  it('🔴 まだ焼いていない器は、配色を変えても**先回りして焼かない**', async () => {
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const scope = hydrateMermaid(b);
    // `fire` を呼ばない = まだ見えていない
    await settle();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(0);
    document.documentElement.setAttribute('data-pkc-theme', 'dark');
    await settle();
    expect(vi.mocked(renderToPng), '見えていない図を先回りで焼いた').toHaveBeenCalledTimes(0);
    scope.dispose();
    b.remove();
  });

  it('🔴 畳んだ後は焼き直さない(外した面のために働かない)', async () => {
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const scope = hydrateMermaid(b);
    fire!([observed[0]!]);
    await settle();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);

    scope.dispose();
    document.documentElement.setAttribute('data-pkc-theme', 'dark');
    await settle();
    expect(vi.mocked(renderToPng), '畳んだ後も焼き直している').toHaveBeenCalledTimes(1);
    // ⚠ 畳んだ時点で URL は返っている(表示の寿命終端 ── 2026-07-27 不可侵指示)
    expect(revoked).toEqual([created[0]]);
    b.remove();
  });

  it('⚠ DOM から外れた器は焼き直さない(detached へ描かない)', async () => {
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const scope = hydrateMermaid(b);
    fire!([observed[0]!]);
    await settle();
    b.remove(); // 器ごと DOM から外れる(dispose はまだ)
    document.documentElement.setAttribute('data-pkc-theme', 'dark');
    await settle();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);
    scope.dispose();
  });
});

/**
 * P8 段⑬: **配色の観測器そのものの寿命**。
 *
 * 🔴 変異試験で `unwatchTheme()` を消しても緑だった ── 焼き直しは `disposed`
 * ガードが止めるので、**「畳んだ後に焼き直さない」test では死なない**。
 * 救い手が別に居るのに、観測点をそこへ置いていた(この repo の規律:
 * 「空振りを直したら、今度は何に救われていないかを問う」)。
 *
 * 消えていた本当の被害は **観測器と購読の残留**:`hydrateMermaid` は差分反映の
 * たびに呼ばれるので、外れない購読は塊の数だけ積もる。だから観測点は
 * **`MutationObserver` を作った / 畳んだ回数**にする。
 *
 * ⚠ 「属性が変わったら実際に焼き直る」端は、上の 4 件(本物の MutationObserver)と
 * `tests/smoke/mermaid.smoke.spec.ts`(実画素)が見る ── **両端に置く**。
 */
describe('配色の観測器の寿命(P8 段⑬)', () => {
  let made = 0;
  let closed = 0;
  const targets: { el: unknown; opts: MutationObserverInit | undefined }[] = [];

  class FakeMO {
    constructor(_cb: unknown) {
      void _cb;
      made += 1;
    }
    observe(el: Node, opts?: MutationObserverInit): void {
      targets.push({ el, opts });
    }
    disconnect(): void {
      closed += 1;
    }
    takeRecords(): [] {
      return [];
    }
  }

  beforeEach(() => {
    made = 0;
    closed = 0;
    targets.length = 0;
    vi.stubGlobal('MutationObserver', FakeMO);
  });

  it('⚠ 配色の属性だけを、`<html>` で見る(全 DOM を観測しない)', () => {
    const scope = hydrateMermaid(block('a'));
    expect(made).toBe(1);
    expect(targets[0]!.el).toBe(document.documentElement);
    expect(targets[0]!.opts?.attributeFilter).toEqual(['data-pkc-theme']);
    expect(targets[0]!.opts?.attributes).toBe(true);
    scope.dispose();
  });

  it('🔴 全部畳んだら観測を止める(外した面のために回り続けない)', () => {
    const d1 = hydrateMermaid(block('a'));
    const d2 = hydrateMermaid(block('b'));
    d1.dispose();
    expect(closed, 'まだ見ている塊があるのに観測を止めた').toBe(0);
    d2.dispose();
    expect(closed, '誰も見ていないのに観測器が回り続けている').toBe(1);
  });

  it('🔴 何回 hydrate しても観測器は **1 つ**(塊の数だけ作らない)', () => {
    const ds = [block('a'), block('b'), block('c'), block('d')].map((b) => hydrateMermaid(b));
    expect(made, '塊の数だけ観測器を作っている').toBe(1);
    for (const d of ds) d.dispose();
    expect(closed).toBe(1);
    // ⚠ 畳んだ後にまた使えること(1 度きりの機構にしない)
    const again = hydrateMermaid(block('e'));
    expect(made).toBe(2);
    again.dispose();
  });
});

/**
 * P8 段⑰: 🔴 **塊を積もらせない / 古い配色を最後に勝たせない**(レビュー H-5 / H-8)。
 *
 * 🔴 直す前の実測:
 * - 器を差し替えながら 5 回 `hydrateMermaid` を呼ぶ(= 編集プレビューの静穏 tick
 *   5 回)と `createObjectURL` 5 回 / `revokeObjectURL` **0 回** ── 画面に無い
 *   PNG の URL が 4 本、編集を抜けるまで生きたままだった
 * - 配色を続けて変えると、**最後に解決した**古い配色の絵が残った(焼くのは非同期で、
 *   後から始まった方が先に終わりうる)
 */
describe('塊の畳み方と焼き直しの世代(P8 段⑰)', () => {
  const created: string[] = [];
  const revoked: string[] = [];

  beforeEach(() => {
    created.length = 0;
    revoked.length = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const u = `blob:p${created.length}`;
      created.push(u);
      return u;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => void revoked.push(u));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }

  it('🔴 器が外れた塊は `prune()` で 0 になり、URL が返る', async () => {
    const host = document.createElement('div');
    host.className = 'wrap';
    document.body.append(host);
    const b = block('graph TD\n A-->B');
    host.append(b);

    const scope = hydrateMermaid(b);
    fire!([observed[0]!]);
    await settle();
    expect(created).toHaveLength(1);
    // まだ画面に居るので畳まない
    expect(scope.prune(), '生きている器を畳んでしまった').toBe(1);
    expect(revoked).toEqual([]);

    // 差分反映が器ごと差し替えた(古い器は detached)
    b.remove();
    expect(scope.prune(), '外れた器が残っている').toBe(0);
    expect(revoked, '外れた器の URL を返していない').toEqual([created[0]]);
    scope.dispose();
    host.remove();
  });

  it('⚠ `prune()` は二重に返さない(dispose と重ねても壊れない)', async () => {
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const scope = hydrateMermaid(b);
    fire!([observed[0]!]);
    await settle();
    b.remove();
    scope.prune();
    scope.prune();
    scope.dispose();
    expect(revoked, '同じ URL を 2 回返している').toEqual([created[0]]);
  });

  it('🔴 焼いている間に配色が変わったら、その結果は**載せない**', async () => {
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const scope = hydrateMermaid(b);
    fire!([observed[0]!]);
    await settle();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);

    // 焼くのを止めたまま配色を 2 回変える
    const held: Array<(v: { png: Blob; cssWidth: number }) => void> = [];
    vi.mocked(renderToPng).mockImplementationOnce(
      () => new Promise((res) => held.push(res)),
    );
    document.documentElement.setAttribute('data-pkc-theme', 'dark');
    await settle();
    const madeBefore = created.length;
    document.documentElement.setAttribute('data-pkc-theme', 'nord');
    await settle();
    // 止めていた 1 枚目(dark)を今ごろ返す ── **載ってはいけない**
    held[0]?.({ png: new Blob(['png']), cssWidth: 320 });
    await settle();
    expect(
      created.length - madeBefore,
      '古い配色の結果が最後に勝って画面へ載った',
    ).toBeLessThanOrEqual(1);
    scope.dispose();
    b.remove();
  });

  it('🔴 **焼いている最中**の器も、配色が変わったら焼き直す', async () => {
    // ⚠ 焼き終わったもの(`urlOf`)だけを対象にすると、ちょうど焼いている 1 枚が
    //    古い配色のまま残る ── 対象は**焼き始めた器**
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const held: Array<(v: { png: Blob; cssWidth: number }) => void> = [];
    vi.mocked(renderToPng).mockImplementationOnce(
      () => new Promise((res) => held.push(res)),
    );
    const scope = hydrateMermaid(b);
    fire!([observed[0]!]);
    await settle();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1); // まだ返っていない

    document.documentElement.setAttribute('data-pkc-theme', 'dark');
    await settle();
    // 🔴 ここが本丸 ── 完了していなくても焼き直しが走る
    expect(
      vi.mocked(renderToPng),
      '焼いている最中の器が古い配色のまま置き去りになる',
    ).toHaveBeenCalledTimes(2);
    expect(vi.mocked(renderToPng).mock.calls[1]![0].theme).toBe('dark');
    held[0]?.({ png: new Blob(['png']), cssWidth: 320 });
    await settle();
    scope.dispose();
    b.remove();
  });

  it('🔴 別の条件で焼き直している最中は、先の焼きが終わっても aria-busy を外さない(#1467)', async () => {
    // ⚠ 先の焼き(古い配色)の `finally` が無条件に外すと、新しい焼きの最中に「書き換わり中」の印が消える
    //    ── smoke はこの印で焼き始めを数えるので、読み上げと計器の両方が嘘になる
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const host = b.querySelector('[data-pkc-mermaid-src]')!;
    const held: Array<(v: { png: Blob; cssWidth: number }) => void> = [];
    vi.mocked(renderToPng)
      .mockImplementationOnce(() => new Promise((res) => held.push(res)))
      .mockImplementationOnce(() => new Promise((res) => held.push(res)));
    const scope = hydrateMermaid(b);
    fire!([observed[observed.length - 1]!]);
    await settle();
    document.documentElement.setAttribute('data-pkc-theme', 'dark');
    await settle();
    expect(held, '配色を変えても焼き直しが飛んでいない(この検査は何も見ていない)').toHaveLength(2);
    held[0]!({ png: new Blob(['png']), cssWidth: 320 }); // 先の焼き(古い配色)だけ終わる
    await settle();
    expect(host.getAttribute('aria-busy'), '新しい焼きの最中に印が外れた').toBe('true');
    held[1]!({ png: new Blob(['png']), cssWidth: 320 });
    await settle();
    expect(host.hasAttribute('aria-busy'), '最後の焼きが終わっても印が残っている').toBe(false);
    scope.dispose();
    b.remove();
  });

  it('⚠ DOM から外れた器は最初から焼かない(先読み列が差し替え済みを焼き続けない)', async () => {
    const b = block('graph TD\n A-->B');
    // ⚠ **append しない**(= 最初から detached)
    const scope = hydrateMermaid(b);
    fire!([observed[0]!]);
    await settle();
    expect(vi.mocked(renderToPng), '画面に無い器を焼いた').toHaveBeenCalledTimes(0);
    scope.dispose();
  });
});

/**
 * P8 段㉘: 🔴 **幅と dpr が変わったら焼き直す**。
 *
 * 🔴 段⑬ は配色について「鍵はあるが焼き直しを起こす者がいない」を直したが、
 * **同じ穴が幅と dpr に残っていた**。実測(preview ビルドを実ブラウザで):
 *
 * | | 器の幅 | PNG 実寸 | dpr |
 * |---|---|---|---|
 * | 初期 | 685px | 688 × 28 | 1 |
 * | 幅を広げた | 974px | **688 × 28**(そのまま) | 1 |
 * | dpr を 3 に | 974px | **688 × 28**(そのまま) | 3 |
 * | 塊を作り直した | 974px | 2928 × 122 | 3 |
 *
 * ── ズームすると**周りの文字だけ鮮明になって図はぼける**。ペイン幅を広げても
 * 図は小さいまま。塊を作り直せば直るので、**鍵は正しく、引き金だけが無かった**。
 *
 * ⚠ 観測点は「焼く関数が呼び直されたか」+「**新しい条件で呼んだか**」。
 * 呼び直しただけで前の幅を渡す実装では意味がない。
 */
describe('幅と dpr を変えたときの焼き直し(P8 段㉘)', () => {
  beforeEach(() => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 200)); // 間引き(150ms)を越える
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }

  /** 器 1 つを焼いた状態まで進める。 */
  async function painted(width: number): Promise<{ b: HTMLElement; scope: MermaidScope }> {
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const host = b.querySelector('[data-pkc-mermaid-src]')!;
    setPaneWidth(host, width);
    const scope = hydrateMermaid(b);
    fire!([observed[0]!]);
    await settle();
    return { b, scope };
  }

  it('⚠ 器の**親**を観る(器そのものではない ── 焼く度に鳴る輪になる)', async () => {
    const { b, scope } = await painted(700);
    const host = b.querySelector('[data-pkc-mermaid-src]')!;
    expect(roObserved, '幅を観ていない').toHaveLength(1);
    expect(roObserved[0], '器そのものを観ている(焼く → 器が広がる → また焼く)').toBe(
      host.parentElement,
    );
    scope.dispose();
    b.remove();
  });

  it('🔴 ペインが広がったら、**新しい幅で**焼き直す', async () => {
    const { b, scope } = await painted(700);
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);
    const before = vi.mocked(renderToPng).mock.calls[0]![0].width;

    setPaneWidth(b.querySelector('[data-pkc-mermaid-src]')!, 1200);
    fireResize!();
    await settle();

    expect(vi.mocked(renderToPng), '幅が変わっても焼き直していない').toHaveBeenCalledTimes(2);
    const after = vi.mocked(renderToPng).mock.calls[1]![0].width;
    // ⚠ **広い幅で**焼いている(呼び直しただけで前の幅を渡すと意味がない)
    expect(after, `幅が更新されていない(${before} → ${after})`).toBeGreaterThan(before);
    scope.dispose();
    b.remove();
  });

  it('🔴 dpr が変わったら、**新しい dpr で**焼き直す', async () => {
    const { b, scope } = await painted(700);
    expect(vi.mocked(renderToPng).mock.calls[0]![0].dpr).toBe(1);

    vi.stubGlobal('devicePixelRatio', 3);
    fireDpr!();
    await settle();

    expect(vi.mocked(renderToPng), 'dpr が変わっても焼き直していない').toHaveBeenCalledTimes(2);
    expect(vi.mocked(renderToPng).mock.calls[1]![0].dpr, 'dpr が更新されていない').toBe(3);
    scope.dispose();
    b.remove();
  });

  /**
   * 🔴 **何も変わっていない通知では焼かない**。`ResizeObserver` は高さの変化でも
   * 鳴る(焼いた `<img>` を入れた瞬間にも鳴る)ので、鳴るたびに焼くと
   * **焼く → 鳴る → 焼く**の輪になり、メインスレッドを掴んだまま離さない。
   */
  it('🔴 幅も dpr も変わっていない通知では焼き直さない(輪を作らない)', async () => {
    const { b, scope } = await painted(700);
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);

    fireResize!();
    await settle();
    fireResize!();
    await settle();

    expect(vi.mocked(renderToPng), '変わっていないのに焼き直した').toHaveBeenCalledTimes(1);
    scope.dispose();
    b.remove();
  });

  /**
   * ⚠ 幅は 16px 刻みに丸めてある ── ドラッグ中の 1px ずつの変化で焼かない。
   * これが効いていないと、ペインを掴んで動かしている間ずっと焼き続ける。
   */
  it('🔴 わずかな幅の変化では焼き直さない(丸めが効いている)', async () => {
    const { b, scope } = await painted(704);
    setPaneWidth(b.querySelector('[data-pkc-mermaid-src]')!, 707);
    fireResize!();
    await settle();
    expect(vi.mocked(renderToPng), '1px の変化で焼き直した').toHaveBeenCalledTimes(1);
    scope.dispose();
    b.remove();
  });

  it('🔴 畳んだら引き金も畳む(外した面のために観測を残さない)', async () => {
    const { b, scope } = await painted(700);
    scope.dispose();
    expect(roDisconnected, '幅の観測器が残っている').toBe(1);
    expect(mqRemoved, 'dpr の問いが残っている').toBeGreaterThan(0);

    // 畳んだ後に鳴っても焼かない
    setPaneWidth(b.querySelector('[data-pkc-mermaid-src]')!, 1400);
    fireResize!();
    await settle();
    expect(vi.mocked(renderToPng), '畳んだ後に焼いた').toHaveBeenCalledTimes(1);
    b.remove();
  });

  it('🔴 非表示中(checkVisibility が偽)は焼き直さず、再表示されたときに新しい幅で 1 回だけ焼く(#1473 / #1480)', async () => {
    const { b, scope } = await painted(700);
    const host = b.querySelector('[data-pkc-mermaid-src]') as HTMLElement;
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);

    // 非表示にする(設定画面等へ遷移)
    b.style.display = 'none';
    setPaneWidth(host, 1400);
    fireResize!();
    await settle();
    expect(vi.mocked(renderToPng), '非表示中に偽の幅で焼き直している').toHaveBeenCalledTimes(1);

    // 再表示する(本文へ戻る)
    b.style.display = '';
    fireResize!();
    await settle();
    expect(vi.mocked(renderToPng), '再表示後に新しい幅で焼き直していない').toHaveBeenCalledTimes(2);
    expect(vi.mocked(renderToPng).mock.calls[1]![0].width).toBe(1408);

    scope.dispose();
    b.remove();
  });

  it('🔴 隠れている器は先読みでも焼かない ── 見えたときに 1 回だけ焼く(#1480)', async () => {
    // 先読みは空き時間に回る。台(happy-dom)には無いので、すぐ回す形で差し込む
    vi.stubGlobal('requestIdleCallback', (cb: IdleRequestCallback) => {
      setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 } as IdleDeadline), 0);
      return 1;
    });
    const b = block('graph TD\n A-->B');
    b.style.display = 'none';
    document.body.append(b);
    const host = b.querySelector('[data-pkc-mermaid-src]') as HTMLElement;
    setPaneWidth(host, 700);
    const scope = hydrateMermaid(b);
    await settle();
    expect(vi.mocked(renderToPng), '隠れている器を先読みで焼いた').toHaveBeenCalledTimes(0);

    b.style.display = '';
    fire!([host]);
    await settle();
    expect(vi.mocked(renderToPng), '見えたのに焼いていない').toHaveBeenCalledTimes(1);

    scope.dispose();
    b.remove();
  });

  it('🔴 隠れている間(details 閉じ等)に配色を変えて戻すと、見えたときに新しい配色で焼き直す(#1480)', async () => {
    const { b, scope } = await painted(700);
    const host = b.querySelector('[data-pkc-mermaid-src]') as HTMLElement;
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(renderToPng).mock.calls[0]![0].theme).toBe('light');

    // 非表示にする(details を閉じる等)
    b.style.display = 'none';

    // テーマを dark に変える
    document.documentElement.setAttribute('data-pkc-theme', 'dark');
    await settle();

    // 非表示中なので焼き直していない
    expect(vi.mocked(renderToPng), '非表示中に焼き直してしまっている').toHaveBeenCalledTimes(1);

    // 🔴 見えたときに知らせが来るよう、観測を戻している(本物の観測器は 1 度見えたら外す ──
    //    戻さないと、下の fire が来ない)。最初の 1 回 + 隠れた間の 1 回。
    expect(
      observed.filter((el) => el === host),
      '隠れた器を観測し直していない(開いても焼き直しの知らせが来ない)',
    ).toHaveLength(2);

    // 再表示する(details を開く)
    b.style.display = '';
    // IntersectionObserver が「見えた」を通知
    fire!([host]);
    await settle();

    // 新しい配色(dark)で焼き直している
    expect(vi.mocked(renderToPng), '再表示後に新しい配色で焼き直していない').toHaveBeenCalledTimes(2);
    expect(vi.mocked(renderToPng).mock.calls[1]![0].theme).toBe('dark');

    scope.dispose();
    b.remove();
  });

  it('🔴 見える器の描画中に隠れた器で recheck されても、gen を進めて見える器を捨てない(変異試験 #1480)', async () => {
    const bA = block('graph TD\n A-->B');
    const bB = block('graph TD\n C-->D');
    document.body.append(bA, bB);
    const hostA = bA.querySelector('[data-pkc-mermaid-src]') as HTMLElement;
    const hostB = bB.querySelector('[data-pkc-mermaid-src]') as HTMLElement;
    setPaneWidth(hostA, 700);
    setPaneWidth(hostB, 700);

    const scope = hydrateMermaid([bA, bB]);

    // B を一度焼いて started に入れる
    fire!([hostB]);
    await settle();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);

    // B を非表示にして幅を変える(recheck で条件不一致にする)
    bB.style.display = 'none';
    setPaneWidth(hostB, 1400);

    // A の焼きを遅延させる Promise
    let finishA!: () => void;
    const promiseA = new Promise<{ png: Blob; cssWidth: number }>((resolve) => {
      finishA = () => resolve({ png: new Blob(['png'], { type: 'image/png' }), cssWidth: 320 });
    });
    vi.mocked(renderToPng).mockImplementationOnce(() => promiseA);

    // A の焼きを開始する(at = gen = 0)
    fire!([hostA]);

    // A が焼いている最中に resize を起こして recheck を走らせる
    // A は 700px のまま条件不変。B は 1400px だが非表示。
    // 正常なら B が非表示なので gen は 0 のまま進まない。
    // 変異(非表示判定が bumped の後)だと B で gen が 1 に進んでしまう！
    fireResize!();
    await settle();

    // A の焼きを完了させる
    finishA();
    await settle();

    // 隠れた B のせいで gen が上がっていなければ、A は捨てられず ready になり img が入る
    expect(vi.mocked(renderToPng), '隠れた器のせいで gen が進み A が 2 度焼きされている').toHaveBeenCalledTimes(2);
    expect(hostA.getAttribute('data-pkc-mermaid-state'), '隠れた器 B で gen が進み、A の焼きが捨てられた').toBe('ready');
    expect(hostA.querySelector('img'), 'A に img が入っていない(<pre> のまま)').not.toBeNull();

    scope.dispose();
    bA.remove();
    bB.remove();
  });

  it('🔴 器 A だけ焼き直すとき、**別の幅で焼いている最中の器 B の結果を捨てない**(世代は器ごと。#1467)', async () => {
    const bA = block('graph TD\n A-->B');
    const bB = block('graph TD\n C-->D');
    document.body.append(bA, bB);
    const hostA = bA.querySelector('[data-pkc-mermaid-src]') as HTMLElement;
    const hostB = bB.querySelector('[data-pkc-mermaid-src]') as HTMLElement;
    setPaneWidth(hostA, 700);
    setPaneWidth(hostB, 1400);
    const scope = hydrateMermaid([bA, bB]);

    // A を焼き終える
    fire!([hostA]);
    await settle();
    expect(hostA.getAttribute('data-pkc-mermaid-state')).toBe('ready');

    // B の焼きを止めておく(正しい条件 = 1400px で焼いている最中)
    let finishB!: () => void;
    vi.mocked(renderToPng).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishB = () => resolve({ png: new Blob(['png'], { type: 'image/png' }), cssWidth: 320 });
        }),
    );
    fire!([hostB]);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(vi.mocked(renderToPng), 'B が焼き始めていない(前提)').toHaveBeenCalledTimes(2);

    // A の幅だけが変わる → A だけ焼き直す。B の条件は変わっていない
    setPaneWidth(hostA, 1200);
    fireResize!();
    await settle();
    expect(vi.mocked(renderToPng), 'A が焼き直されていない(前提)').toHaveBeenCalledTimes(3);

    finishB();
    await settle();

    expect(vi.mocked(renderToPng), 'B を焼き直している(捨てた結果の穴埋め)').toHaveBeenCalledTimes(3);
    expect(
      hostB.getAttribute('data-pkc-mermaid-state'),
      'A の焼き直しで B の焼き上がりが捨てられ、原文のまま残った',
    ).toBe('ready');
    expect(hostB.querySelector('img')).not.toBeNull();

    scope.dispose();
    bA.remove();
    bB.remove();
  });
});

/**
 * P8 段㉘: 🔴 **掴んで動かしている間は焼かない**(間引き)。
 *
 * `ResizeObserver` はペインをドラッグしている間フレームごとに鳴る。焼くのは
 * メインスレッドなので、鳴るたびに焼くと**掴んでいる間ずっと詰まる**
 * (しかも途中の幅で焼いた絵は、離した瞬間に全部捨てられる)。
 *
 * ⚠ 観測点は「間引きの秒数」ではなく「**途中の幅で焼かなかったか**」──
 * 秒数を見る test は実装を写しただけで、何も守らない。
 */
describe('幅を掴んで動かしている間の間引き(P8 段㉘)', () => {
  beforeEach(() => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('🔴 ドラッグ中の途中の幅では焼かず、**落ち着いた幅で 1 回だけ**焼く', async () => {
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const host = b.querySelector('[data-pkc-mermaid-src]')!;
    setPaneWidth(host, 700);
    const scope = hydrateMermaid(b);
    fire!([observed[0]!]);
    await new Promise((r) => setTimeout(r, 200));
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);

    // 掴んで動かす(フレームごとに幅が変わって鳴る)
    for (const w of [900, 1100, 1300]) {
      setPaneWidth(host, w);
      fireResize!();
      await new Promise((r) => setTimeout(r, 15)); // 1 フレームぶん(間引きより短い)
    }
    // 離した後、落ち着くのを待つ
    await new Promise((r) => setTimeout(r, 250));

    expect(
      vi.mocked(renderToPng),
      '途中の幅でも焼いている(掴んでいる間ずっと焼き続ける)',
    ).toHaveBeenCalledTimes(2);
    // ⚠ **最後の幅**で焼けている(途中で止まっていない)
    const last = vi.mocked(renderToPng).mock.calls[1]![0].width;
    expect(last, `落ち着いた幅で焼いていない(${last})`).toBeGreaterThan(1200);

    scope.dispose();
    b.remove();
  });
});

describe('差し替えを 1 コマにまとめる(#1467)', () => {
  /** 次のコマ(requestAnimationFrame)を手で進める。 */
  let frames: FrameRequestCallback[] = [];
  const runFrame = (): void => {
    const cbs = frames;
    frames = [];
    for (const cb of cbs) cb(0);
  };
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {
      frames = [];
    });
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }

  function mount(n: number): { root: HTMLElement; hosts: HTMLElement[] } {
    const root = document.createElement('div');
    for (let i = 0; i < n; i++) root.append(block(`graph TD\n A${i}-->B`));
    document.body.append(root);
    const hosts = [...root.querySelectorAll<HTMLElement>('[data-pkc-mermaid-src]')];
    for (const h of hosts) setPaneWidth(h, 700);
    return { root, hosts };
  }
  const images = (root: ParentNode): number => root.querySelectorAll('img').length;

  it('🔴 同じ間に焼けた図は、次のコマで**まとめて**差し替える(1 枚ずつ配置をやり直させない)', async () => {
    const { root, hosts } = mount(3);
    const scope = hydrateMermaid([...root.children]);
    fire!(hosts);
    await settle();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(3);
    expect(images(root), 'コマを待たずに 1 枚ずつ差し替えている').toBe(0);
    expect(frames, '差し替えごとにコマを予約している').toHaveLength(1);
    runFrame();
    expect(images(root), 'まとめた差し替えが載っていない').toBe(3);
    scope.dispose();
    root.remove();
  });

  /** 署名 + IHDR(幅・高さまで)だけの PNG の先頭。後ろに中身のふりをした詰め物を付ける。 */
  function pngBlob(width: number, height: number): Blob {
    const bytes = new Uint8Array(64);
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82], 0);
    const v = new DataView(bytes.buffer);
    v.setUint32(16, width);
    v.setUint32(20, height);
    return new Blob([bytes], { type: 'image/png' });
  }

  it('🔴 差し替える `<img>` は、**載った時点で**縦横を持っている(読み込み前に器を縮ませない)', async () => {
    const { root, hosts } = mount(2);
    // dpr 2 で焼いた 1376×286 を 688px 幅で置く図と、大きさの読めない図(対照)
    vi.mocked(renderToPng)
      .mockResolvedValueOnce({ png: pngBlob(1376, 286), cssWidth: 688 })
      .mockResolvedValueOnce({ png: new Blob(['png'], { type: 'image/png' }), cssWidth: 320 });
    const scope = hydrateMermaid([...root.children]);
    fire!([hosts[0]!]);
    await settle();
    fire!([hosts[1]!]);
    await settle();
    runFrame();
    const sized = hosts[0]!.querySelector('img')!;
    expect(sized, '大きさの読める図が載っていない').not.toBeNull();
    // ⚠ 置く幅に合わせた値(焼いた画素数 1376×286 ではない)
    expect([sized.getAttribute('width'), sized.getAttribute('height')]).toEqual(['688', '143']);
    // ⚠ 見た目の大きさは今までどおり `style` が決める
    expect([sized.style.width, sized.style.height, sized.style.maxWidth]).toEqual(['688px', 'auto', '100%']);
    // 対照 ── 大きさが読めない絵も、今までどおり載る(属性は書かない)
    const plain = hosts[1]!.querySelector('img')!;
    expect(plain, '大きさの読めない図が載っていない').not.toBeNull();
    expect([plain.hasAttribute('width'), plain.hasAttribute('height')]).toEqual([false, false]);
    expect(plain.style.width).toBe('320px');
    scope.dispose();
    root.remove();
  });

  it('🔴 1 枚の差し替えが失敗しても、同じコマの残りは載る(失敗はその図にだけ出る)', async () => {
    const { root, hosts } = mount(2);
    vi.mocked(URL.createObjectURL).mockImplementationOnce(() => {
      throw new Error('boom');
    });
    const scope = hydrateMermaid([...root.children]);
    fire!(hosts);
    await settle();
    runFrame();
    await settle();
    expect(hosts[0]!.getAttribute('data-pkc-mermaid-state')).toBe('failed');
    expect(hosts[1]!.getAttribute('data-pkc-mermaid-state'), '失敗に巻き込まれて残りが載らない').toBe('ready');
    scope.dispose();
    root.remove();
  });

  it('⚠ 待っている間に畳んだら載せない(畳んだ面に描かない)', async () => {
    const { root, hosts } = mount(1);
    const scope = hydrateMermaid([...root.children]);
    fire!(hosts);
    await settle();
    scope.dispose();
    runFrame();
    expect(images(root), '畳んだ後に差し替えた').toBe(0);
    root.remove();
  });

  it('⚠ 背景のタブ(見えていない)では、コマを待たずに差し替える(止まったコマで先読みを止めない)', async () => {
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { root, hosts } = mount(2);
    const scope = hydrateMermaid([...root.children]);
    fire!(hosts);
    await settle();
    expect(frames, '見えていないのにコマを予約した').toHaveLength(0);
    expect(images(root), '見えていないときに差し替わっていない').toBe(2);
    vis.mockRestore();
    scope.dispose();
    root.remove();
  });

  it('🔑 先読みは空き時間 1 回で 8 枚まで始める(1 枚ずつだと、まとめる相手がいない)', async () => {
    const idles: IdleRequestCallback[] = [];
    vi.stubGlobal('requestIdleCallback', (cb: IdleRequestCallback) => {
      idles.push(cb);
      return idles.length;
    });
    const { root } = mount(10);
    const scope = hydrateMermaid([...root.children]);
    expect(idles).toHaveLength(1);
    idles.shift()!({ didTimeout: false, timeRemaining: () => 50 } as IdleDeadline);
    await settle();
    expect(vi.mocked(renderToPng), '1 回の空き時間に始めた枚数').toHaveBeenCalledTimes(8);
    // 🔑 次の束は、この束が**載り終わってから**(載る前に次の空き時間を取らない)
    expect(idles, '束が載る前に次の空き時間を取った').toHaveLength(0);
    runFrame();
    await settle();
    expect(idles, '残りのために空き時間を取り直していない').toHaveLength(1);
    idles.shift()!({ didTimeout: false, timeRemaining: () => 50 } as IdleDeadline);
    await settle();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(10);
    scope.dispose();
    root.remove();
  });
});

describe('打っている間は、画面の外の図の先読みを始めない(#1467)', () => {
  const idles: IdleRequestCallback[] = [];
  const runIdle = (): void => {
    idles.shift()!({ didTimeout: false, timeRemaining: () => 50 } as IdleDeadline);
  };
  /** microtask を流す(焼きは Promise なので、fake timer の外で進む)。 */
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  function mount(n: number): HTMLElement {
    const root = document.createElement('div');
    for (let i = 0; i < n; i++) root.append(block(`graph TD\n A${i}-->B`));
    document.body.append(root);
    for (const h of root.querySelectorAll<HTMLElement>('[data-pkc-mermaid-src]')) setPaneWidth(h, 700);
    return root;
  }
  const typeKey = (): void => {
    const ta = document.createElement('textarea');
    document.body.append(ta);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.remove();
  };
  beforeEach(() => {
    idles.length = 0;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    vi.setSystemTime(1_000_000);
    resetTyping();
    vi.stubGlobal('requestIdleCallback', (cb: IdleRequestCallback) => {
      idles.push(cb);
      return idles.length;
    });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
      setTimeout(() => cb(0), 0) as unknown as number,
    );
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetTyping();
  });

  it('🔴 入力の listener は読み込んだときに付く(1 度も聞かれていなくても最初の打鍵を拾う)', async () => {
    vi.resetModules();
    const fresh = await import('../../src/adapter/ui/render/typing-gate');
    fresh.resetTyping();
    // ⚠ typingQuietIn を呼ぶ前に打つ(最初に聞かれたときに付ける作りだと、この打鍵を取りこぼす)
    typeKey();
    expect(fresh.typingQuietIn(), '読み込んだだけでは打鍵を拾っていない').toBeGreaterThan(0);
  });

  it('🔴 時計が巻き戻っても、待つのは静かな時間 1 回ぶんまで', () => {
    noteTyping(10_000_000); // 巻き戻る前の時刻に打った(= いまから見ると未来)
    expect(typingQuietIn(1_000)).toBeLessThanOrEqual(TYPING_QUIET_MS);
    expect(typingQuietIn(1_000)).toBeGreaterThan(0);
  });

  it('🔴 打った直後は新しい先読みを始めず、止まって 1 秒たつと再開する', async () => {
    const root = mount(10);
    const scope = hydrateMermaid([...root.children]);
    typeKey();
    runIdle();
    await flush();
    expect(vi.mocked(renderToPng), '打っている最中に先読みを始めた').toHaveBeenCalledTimes(0);
    expect(idles, '待つ間に空き時間を取っていない').toHaveLength(0);
    await vi.advanceTimersByTimeAsync(TYPING_QUIET_MS - 1);
    expect(idles, '止まって 1 秒たつ前に再開した').toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(idles, '止まって 1 秒たったのに再開しない').toHaveLength(1);
    runIdle();
    await flush();
    expect(vi.mocked(renderToPng), '再開後に 1 束(8 枚)始める').toHaveBeenCalledTimes(8);
    scope.dispose();
    root.remove();
  });

  it('🔴 待っている間にまた打てば、待ちは延びる', async () => {
    const root = mount(10);
    const scope = hydrateMermaid([...root.children]);
    typeKey();
    runIdle();
    await vi.advanceTimersByTimeAsync(600);
    typeKey(); // 600ms 時点でもう 1 打
    await vi.advanceTimersByTimeAsync(400); // 最初の待ちが明ける
    expect(idles).toHaveLength(1);
    runIdle();
    await flush();
    expect(vi.mocked(renderToPng), '2 打目の後に始めた').toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(idles).toHaveLength(1);
    runIdle();
    await flush();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(8);
    scope.dispose();
    root.remove();
  });

  it('🔴 画面に見えている図は、打っている間も焼く(止めるのは先読みだけ)', async () => {
    const root = mount(10);
    const hosts = [...root.querySelectorAll<HTMLElement>('[data-pkc-mermaid-src]')];
    const scope = hydrateMermaid([...root.children]);
    typeKey();
    fire!([hosts[9]!]);
    await flush();
    expect(vi.mocked(renderToPng), '見えている図を打鍵中に焼いていない').toHaveBeenCalledTimes(1);
    scope.dispose();
    root.remove();
  });

  it('⚠ 待っている間に畳んだら、再開しない(編集を終えて面が作り直された後に焼かない)', async () => {
    const root = mount(10);
    const scope = hydrateMermaid([...root.children]);
    typeKey();
    runIdle();
    scope.dispose();
    expect(vi.getTimerCount(), '畳んだのに待ちの timer が残っている').toBe(0);
    await vi.advanceTimersByTimeAsync(TYPING_QUIET_MS + 10);
    expect(idles, '畳んだ後に空き時間を取った').toHaveLength(0);
    root.remove();
  });

  it('🔑 入力が無ければ、いつもどおり即座に始める(対照群)', async () => {
    const root = mount(10);
    const scope = hydrateMermaid([...root.children]);
    runIdle();
    await flush();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(8);
    scope.dispose();
    root.remove();
  });
});

describe('🔴 hydrateAllNow(印刷の前 ── 見えるのを待たずに全部描く。#1087)', () => {
  it('観測も先読みも動いていなくても、根の中の未描画の図を全部描いて、描き終えてから解決する', async () => {
    // ⚠ 空き時間の先読みに救われないよう、取れない環境にする(救われるとこの test は何も見ていない)
    vi.stubGlobal('requestIdleCallback', undefined);
    const root = document.createElement('div');
    root.append(block('graph TD\n A-->B'), block('graph TD\n C-->D'), block('graph TD\n E-->F'));
    document.body.append(root);
    const scope = hydrateMermaid([...root.children]);
    const hosts = [...root.querySelectorAll<HTMLElement>('[data-pkc-mermaid-src]')];
    expect(hosts).toHaveLength(3);
    // 対照群:放っておくと誰も描いていない(IntersectionObserver は鳴らさない)
    expect(vi.mocked(renderToPng)).not.toHaveBeenCalled();

    await hydrateAllNow(root);

    expect(vi.mocked(renderToPng), '3 枚とも焼いていない').toHaveBeenCalledTimes(3);
    for (const h of hosts) {
      expect(h.getAttribute('data-pkc-mermaid-state'), '解決した時点で載っていない').toBe('ready');
      expect(h.querySelector('img[data-pkc-field="mermaid-image"]')).not.toBeNull();
    }
    scope.dispose();
    root.remove();
  });

  it('根の外の図には触らない / 失敗した図も「終わり」に数える', async () => {
    vi.stubGlobal('requestIdleCallback', undefined);
    const inside = document.createElement('div');
    const outside = document.createElement('div');
    inside.append(block('in'));
    outside.append(block('out'));
    document.body.append(inside, outside);
    const sIn = hydrateMermaid([...inside.children]);
    const sOut = hydrateMermaid([...outside.children]);
    vi.mocked(renderToPng).mockRejectedValueOnce(new Error('bad'));

    await hydrateAllNow(inside);

    expect(inside.querySelector('[data-pkc-mermaid-src]')!.getAttribute('data-pkc-mermaid-state')).toBe('failed');
    expect(outside.querySelector('[data-pkc-mermaid-src]')!.getAttribute('data-pkc-mermaid-state')).toBeNull();
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);
    sIn.dispose();
    sOut.dispose();
    inside.remove();
    outside.remove();
  });

  it('描き終えた図は焼き直さず、畳んだ塊には頼まない', async () => {
    vi.stubGlobal('requestIdleCallback', undefined);
    const root = document.createElement('div');
    root.append(block('x'));
    document.body.append(root);
    const scope = hydrateMermaid([...root.children]);
    await hydrateAllNow(root);
    await hydrateAllNow(root);
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);
    scope.dispose();
    const root2 = document.createElement('div');
    root2.append(block('y'));
    await hydrateAllNow(root2);
    expect(vi.mocked(renderToPng)).toHaveBeenCalledTimes(1);
    root.remove();
  });
});

/**
 * 🔴 **大きさを固定した図(`width=` / `height=`)を、条件が同じなら焼き直さない**。
 *
 * 実測(直す前): 焼いたときの鍵は「固定の幅・高さ・volatile」で作るのに、焼き直しの判定(`recheck`)は
 *   「器の幅だけ」で鍵を作っていた ── 固定した幅・高さの図では 2 つの鍵が**永久に一致しない**ので、幅も dpr もテーマも原文も
 *   変わっていない通知(ペインの高さの変化・`<img>` を入れた瞬間の `ResizeObserver`・同じテーマの書き直し)の
 *   たびに焼き直していた(固定 320 × 180 のグラフ: 何も変わらない通知 3 回で焼き 1 → 4 回)。
 * 🔑 直し方: 鍵を作る所を 1 つにし、焼く側と判定する側が同じ関数を呼ぶ。
 * ⚠ 対照: 条件が本当に変わったとき(テーマ / dpr / 原文 / `%` 指定での器の幅)は必ず焼き直す。
 * ⚠ `volatile` は `cacheKey` の字に入らない(置き方だけに効く)ので、直す前も実害は無かった ──
 *   最後の 1 件は「鍵を 1 か所に寄せても、焼き直しで volatile が落ちない」回帰の pin(直す前も緑)。
 */
describe('大きさを固定した図の焼き直し(同じ条件では 0 回)', () => {
  beforeEach(() => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 200)); // 間引き(150ms)を越える
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }

  /** 器の縦横の固定(`data-pkc-fixed-width` / `-height`)から大きさを決める種類(グラフの `chartRasterSize` と同じ形)。 */
  const SIZED_KIND: DiagramKind = {
    ...MERMAID_KIND,
    rasterSize: (_source, fence, base) => {
      const width =
        fence.width === undefined ? base : fence.width.unit === 'px' ? fence.width.value : Math.round((base * fence.width.value) / 100);
      return fence.height === undefined ? { width } : { width, height: fence.height };
    },
  };

  async function paintedSized(
    attrs: Record<string, string>,
    opts?: { volatile?: boolean },
  ): Promise<{ b: HTMLElement; host: HTMLElement; scope: MermaidScope }> {
    const b = block('graph TD\n A-->B');
    document.body.append(b);
    const host = b.querySelector('[data-pkc-mermaid-src]') as HTMLElement;
    for (const [k, v] of Object.entries(attrs)) host.setAttribute(k, v);
    setPaneWidth(host, 700);
    const scope = hydrateDiagrams(b, SIZED_KIND, opts);
    fire!([observed[0]!]);
    await settle();
    expect(vi.mocked(renderToPng), '最初の焼き(前提)').toHaveBeenCalledTimes(1);
    return { b, host, scope };
  }

  /** 何も変わっていない通知を 3 種(幅の観測・dpr の問い・同じ値のテーマの書き直し)。 */
  async function noOpTriggers(): Promise<void> {
    fireResize!();
    await settle();
    fireDpr!();
    await settle();
    document.documentElement.setAttribute('data-pkc-theme', 'light');
    await settle();
  }

  it('🔴 width=320 height=180 の図は、何も変わっていない通知では焼き直さない', async () => {
    const { b, scope } = await paintedSized({ 'data-pkc-fixed-width': '320px', 'data-pkc-fixed-height': '180' });
    expect(vi.mocked(renderToPng).mock.calls[0]![0]).toMatchObject({ width: 320, height: 180 });
    await noOpTriggers();
    expect(vi.mocked(renderToPng), '大きさを固定した図を、条件が同じなのに焼き直した').toHaveBeenCalledTimes(1);
    scope.dispose();
    b.remove();
  });

  it('🔴 px で固定した図は、ペインの幅が変わっても焼き直さない(焼く大きさが変わらない)', async () => {
    const { b, host, scope } = await paintedSized({ 'data-pkc-fixed-width': '320px', 'data-pkc-fixed-height': '180' });
    setPaneWidth(host, 1200);
    fireResize!();
    await settle();
    expect(vi.mocked(renderToPng), '焼く大きさが同じなのに焼き直した').toHaveBeenCalledTimes(1);
    scope.dispose();
    b.remove();
  });

  it('🔴 対照: テーマ / dpr / 原文が変われば固定の図も焼き直す(固定の大きさのまま)', async () => {
    const { b, host, scope } = await paintedSized({ 'data-pkc-fixed-width': '320px', 'data-pkc-fixed-height': '180' });
    document.documentElement.setAttribute('data-pkc-theme', 'dark');
    await settle();
    expect(vi.mocked(renderToPng), 'テーマが変わっても焼き直していない').toHaveBeenCalledTimes(2);
    expect(vi.mocked(renderToPng).mock.calls[1]![0]).toMatchObject({ theme: 'dark', width: 320, height: 180 });

    vi.stubGlobal('devicePixelRatio', 2);
    fireDpr!();
    await settle();
    expect(vi.mocked(renderToPng), 'dpr が変わっても焼き直していない').toHaveBeenCalledTimes(3);
    expect(vi.mocked(renderToPng).mock.calls[2]![0]).toMatchObject({ dpr: 2, width: 320, height: 180 });

    host.setAttribute('data-pkc-mermaid-src', 'graph TD\n A-->C');
    fireResize!();
    await settle();
    expect(vi.mocked(renderToPng), '原文が変わっても焼き直していない').toHaveBeenCalledTimes(4);
    expect(vi.mocked(renderToPng).mock.calls[3]![0].source).toBe('graph TD\n A-->C');

    // 変わった後は、また同じ条件 ── 焼き直さない
    fireResize!();
    await settle();
    expect(vi.mocked(renderToPng), '新しい条件で焼いた後、同じ条件で焼き直した').toHaveBeenCalledTimes(4);
    scope.dispose();
    b.remove();
  });

  it('🔴 対照: % で固定した図は、ペインの幅が変われば新しい幅で焼き直す', async () => {
    const { b, host, scope } = await paintedSized({ 'data-pkc-fixed-width': '50%' });
    const before = vi.mocked(renderToPng).mock.calls[0]![0].width;
    await noOpTriggers();
    expect(vi.mocked(renderToPng), '% 指定の図を、条件が同じなのに焼き直した').toHaveBeenCalledTimes(1);
    setPaneWidth(host, 1200);
    fireResize!();
    await settle();
    expect(vi.mocked(renderToPng), '% 指定の図が、器の幅の変化で焼き直されない').toHaveBeenCalledTimes(2);
    expect(vi.mocked(renderToPng).mock.calls[1]![0].width).toBeGreaterThan(before);
    scope.dispose();
    b.remove();
  });

  it('編集プレビューの図(volatile)は、同じ条件では焼き直さず、焼き直しでも volatile を保つ(回帰の pin)', async () => {
    const { b, scope } = await paintedSized({}, { volatile: true });
    expect(vi.mocked(renderToPng).mock.calls[0]![0].volatile).toBe(true);
    await noOpTriggers();
    expect(vi.mocked(renderToPng), 'volatile の図を、条件が同じなのに焼き直した').toHaveBeenCalledTimes(1);
    document.documentElement.setAttribute('data-pkc-theme', 'dark');
    await settle();
    expect(vi.mocked(renderToPng), '対照: テーマが変わっても焼き直していない').toHaveBeenCalledTimes(2);
    expect(vi.mocked(renderToPng).mock.calls[1]![0].volatile, '焼き直しで volatile が落ちた').toBe(true);
    scope.dispose();
    b.remove();
  });
});
