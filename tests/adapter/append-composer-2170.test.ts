/** @vitest-environment happy-dom */
/**
 * 🔴 **#2170 段 1 ── 追記欄のコンポーザーカード**(`＋` の添付・挿入の一覧 / 円形の送信 / 音声入力)。
 *
 * 観測点は「押した所から、打つ欄の字・差し込みの口・本文まで」(属性の付け外しで止めない)。
 * 寸法(1 段・44px・36px・重なり)は CSS の話なので、実ブラウザの `tests/smoke/append-ui.smoke.spec.ts` が 5 幅で測る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { AppendBoxRenderer } from '../../src/adapter/ui/render/append-box';
import { bindActions, type BinderServices } from '../../src/adapter/ui/actions/binder';
import {
  APPEND_MENU_NAME,
  APPEND_MENU_ROWS,
  APPEND_MENU_TITLE,
  APPEND_STAMP_COMMAND,
  appendMenuItems,
} from '../../src/adapter/ui/render/append-menu';
import { NOW_STAMP_COMMANDS } from '../../src/features/datetime/datetime-format';
import { ICON_NAMES } from '../../src/features/icon/symbols';
import {
  DICTATION_NAME,
  DICTATION_TITLE,
  STOP_GRACE_MS,
  dictationErrorMessage,
  dictationSupported,
  startDictation,
} from '../../src/adapter/platform/dictation';

function meta(lid: string): EntryMeta {
  return {
    lid,
    title: 't-' + lid,
    archetype: 'text',
    createdAt: null,
    updatedAt: null,
    entryOrder: 1,
    status: null,
    date: null,
    archived: false,
    bodyChars: null,
  };
}

const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * 音声認識の作り物(確定した字を 1 区切りずつ送れる)。
 * ⚠ 実物に合わせ、`stop()` の**後に**最後の確定した字(`finalOnStop`)を届け、それから `onend` を呼ぶ(非同期)。
 *   `hang` なら `onend` を呼ばない(終わりが来ないブラウザ)。`abort()` は字を届けずすぐ終わる。
 */
class FakeRecognition {
  static last: FakeRecognition | null = null;
  finalOnStop: string | null = null;
  hang = false;
  aborted = false;
  lang = '';
  continuous = false;
  interimResults = true;
  onresult: ((ev: unknown) => void) | null = null;
  onerror: ((ev: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = false;
  constructor() {
    FakeRecognition.last = this;
  }
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
    setTimeout(() => {
      if (this.finalOnStop !== null) this.say(this.finalOnStop);
      if (!this.hang) this.onend?.();
    }, 0);
  }
  abort(): void {
    this.aborted = true;
    this.onend?.();
  }
  say(text: string): void {
    const r = Object.assign([{ transcript: text }], { isFinal: true });
    this.onresult?.({ resultIndex: 0, results: [r] });
  }
}

beforeEach(() => {
  document.body.textContent = '';
  FakeRecognition.last = null;
});
afterEach(() => {
  delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
  vi.useRealTimers();
});

function setup(opts: { body?: string; voice?: boolean; services?: Partial<BinderServices> } = {}) {
  if (opts.voice === true)
    (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = FakeRecognition;
  const root = document.createElement('div');
  document.body.append(root);
  const d = new Dispatcher();
  const box = new AppendBoxRenderer(buildShell(root).append);
  d.onState((s) => box.render(s));
  const pasteImages = vi.fn(async (files: readonly File[]) => files.map((f) => `![${f.name}](asset:k-${f.name})`));
  const attachFiles = vi.fn();
  const showStatus = vi.fn();
  bindActions(root, d, { pasteImages, attachFiles, showStatus, ...opts.services });
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('n1'), meta('n2')], relations: [] });
  d.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
  d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: opts.body ?? '本文\n' });
  const q = <T extends HTMLElement>(s: string): T => root.querySelector<T>(s)!;
  const input = q<HTMLTextAreaElement>('[data-pkc-field="append-input"]');
  const menu = (): HTMLElement | null => root.querySelector<HTMLElement>('[data-pkc-region="context-menu"]');
  return { root, d, q, input, menu, pasteImages, attachFiles, showStatus };
}

describe('`＋` の一覧の表(#2170 段 1)', () => {
  it('🔴 7 項目: ファイル・画像・クリップボード・日付・時刻・チェック項目・タスクセット(アイコン + 名前 + 説明)', () => {
    const items = appendMenuItems();
    expect(items.map((i) => i.label)).toEqual([
      'ファイルを添付',
      '画像を入れる',
      'クリップボードの画像を貼る',
      '今日の日付を挿入',
      '現在時刻を挿入',
      'チェック項目(タスク)を挿入',
      'タスクセットを展開',
    ]);
    for (const it of items) {
      expect(it.icon, `${it.label} に絵が無い(標準書 §7)`).toBeDefined();
      expect(ICON_NAMES, `${it.label} の絵が書体に登記されていない(豆腐になる)`).toContain(it.icon);
      expect((it.hint ?? '').length, `${it.label} に説明が無い`).toBeGreaterThan(8);
    }
    // 🔑 タスクセットは既存の受け手(日付ノートのバー・操作を探すと同じ)。新しい受け手を作らない
    expect(items.at(-1)!.action).toBe('expand-task-set');
    expect(items.slice(0, -1).every((i) => i.action === 'append-insert')).toBe(true);
    // 日付・時刻はショートカットキーと同じ命令(字の形の正本は 1 か所)
    for (const op of ['date', 'time'] as const) expect(NOW_STAMP_COMMANDS[APPEND_STAMP_COMMAND[op]!]).toBeTypeOf('function');
    expect(new Set(APPEND_MENU_ROWS.filter((r) => r.op !== undefined).map((r) => r.op)).size, 'op が重複している').toBe(6);
  });
});

describe('カードの組み立てと名前(#2170 段 1・標準書 §5)', () => {
  it('🔴 `＋` は一覧を開くボタン(aria-haspopup・名前・説明・アイコンだけ)', () => {
    const { q } = setup();
    const plus = q('[data-pkc-action="open-append-menu"]');
    expect(plus.getAttribute('aria-haspopup')).toBe('menu');
    expect(plus.getAttribute('aria-label')).toBe(APPEND_MENU_NAME);
    expect(plus.title).toBe(APPEND_MENU_TITLE);
    expect(plus.hasAttribute('data-pkc-icon-only')).toBe(true);
    expect(plus.querySelector('[data-pkc-icon]')?.getAttribute('data-pkc-symbol')).toBe('plus');
  });

  it('🔴 下段の見えるボタンは全部、名前(aria-label)と「名前: 起きること」の説明を持つ(固定の字と突き合わせる)', () => {
    const { q } = setup({ voice: true });
    const shown = [...q('[data-pkc-field="append-bar"]').querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.closest('[hidden]') === null,
    );
    expect(shown.map((b) => b.getAttribute('data-pkc-action'))).toEqual(['open-append-menu', 'append-voice', 'append-entry']);
    const want: Record<string, readonly [string, string]> = {
      'open-append-menu': ['添付・挿入メニューを開く', '添付・挿入: ファイル添付・画像・日付・タスクセットなどを挿入'],
      'append-voice': [DICTATION_NAME, DICTATION_TITLE],
      'append-entry': ['追記を送信', '追記を送信: 打った内容をノートに追記します'],
    };
    for (const b of shown) {
      const action = b.getAttribute('data-pkc-action')!;
      const [name, title] = want[action]!;
      expect(b.getAttribute('aria-label'), `${action} の名前`).toBe(name);
      // ⚠ 送信の説明はショートカットキーの括弧が後ろに付く(指の端末では付かない)── 頭の「名前: 起きること」を見る
      expect(b.title.startsWith(title), `${action} の説明が「${title}」で始まらない(${b.title})`).toBe(true);
      expect(b.hasAttribute('data-pkc-icon-only')).toBe(true);
    }
    expect(DICTATION_TITLE.startsWith(`${DICTATION_NAME}: `)).toBe(true);
    // 元に戻す(追記が通るまで隠れている)も同じ作法
    const undo = q<HTMLButtonElement>('[data-pkc-action="undo-append"]');
    expect(undo.getAttribute('aria-label')).toBe('元に戻す');
    expect(undo.title.startsWith('元に戻す: ')).toBe(true);
  });

  it('🔴 送信は円形の主(上向きの矢印)で、名前は「追記を送信」・説明にショートカットキー', () => {
    const { q } = setup();
    const send = q<HTMLButtonElement>('[data-pkc-action="append-entry"]');
    expect(send.getAttribute('data-pkc-variant')).toBe('primary');
    expect(send.getAttribute('aria-label')).toBe('追記を送信');
    expect(send.querySelector('[data-pkc-icon]')?.getAttribute('data-pkc-symbol')).toBe('send');
    expect(send.title.startsWith('追記を送信: ')).toBe(true);
    expect(send.title, 'ショートカットキー(既定 Ctrl+Enter)が説明に無い').toMatch(/Enter/);
    // ⚠ 名前の字は器の中に残す(読み上げ・`textContent` の検査)
    expect(send.textContent).toBe('追記');
  });

  it('🔴 空の間は送信が淡い印(data-pkc-empty)・字を打つと外れる・空白だけなら付く ── ただし押せる(disabled ではない)', () => {
    const { q, input } = setup();
    const send = q<HTMLButtonElement>('[data-pkc-action="append-entry"]');
    expect(send.hasAttribute('data-pkc-empty')).toBe(true);
    expect(send.disabled).toBe(false);
    input.value = 'メモ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(send.hasAttribute('data-pkc-empty')).toBe(false);
    input.value = '   \n';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(send.hasAttribute('data-pkc-empty')).toBe(true);
  });

  it('🔴 別のノートへ移ると、預かった打ちかけに合わせて送信の印も変わる(打ちかけの無いノートでは淡い)', () => {
    const { d, q, input } = setup();
    const send = q<HTMLButtonElement>('[data-pkc-action="append-entry"]');
    input.value = 'n1 のメモ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'n2' });
    d.dispatch({ type: 'BODY_LOADED', lid: 'n2', body: 'b\n' });
    expect(input.value).toBe('');
    expect(send.hasAttribute('data-pkc-empty')).toBe(true);
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
    d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: '本文\n' });
    expect(input.value).toBe('n1 のメモ');
    expect(send.hasAttribute('data-pkc-empty')).toBe(false);
  });

  it('🔴 器を作り直さない: 状態が動いても、カード・打つ欄・送信・`＋` は同じ節点のまま(打ちかけと焦点が消えない)', () => {
    const { d, q, input } = setup({ body: '# 見出し\n本文\n' });
    const before = ['append-form', 'append-input', 'append-bar', 'append-strip'].map((f) => q(`[data-pkc-field="${f}"]`));
    const target = q('[data-pkc-field="append-target"]');
    const buttons = ['append-entry', 'open-append-menu', 'undo-append'].map((a) => q(`[data-pkc-action="${a}"]`));
    input.value = '打ちかけ';
    input.focus();
    d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: '# 見出し\n本文\n\n## 増えた見出し\n' });
    d.dispatch({ type: 'START_EDIT' });
    d.dispatch({ type: 'CANCEL_EDIT' });
    // ⚠ `toEqual` は DOM を形で比べる(作り直しても同形なら通る)── 節点そのものを `toBe` で比べる
    for (const [i, f] of ['append-form', 'append-input', 'append-bar', 'append-strip'].entries())
      expect(q(`[data-pkc-field="${f}"]`), `${f} が作り直された`).toBe(before[i]);
    expect(q('[data-pkc-field="append-target"]'), '追記先の選択が作り直された').toBe(target);
    for (const [i, a] of ['append-entry', 'open-append-menu', 'undo-append'].entries())
      expect(q(`[data-pkc-action="${a}"]`), `${a} が作り直された`).toBe(buttons[i]);
    expect(input.value).toBe('打ちかけ');
  });
});

describe('`＋` を押す(#2170 段 1)', () => {
  it('🔴 1 回目で一覧が開き 7 項目が並ぶ・2 回目で閉じる(片道にしない)', () => {
    const { q, menu } = setup();
    const plus = q('[data-pkc-action="open-append-menu"]');
    plus.click();
    expect(menu(), '押しても一覧が出ない(同じクリックで閉じた)').not.toBeNull();
    const labels = [...menu()!.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels).toEqual(APPEND_MENU_ROWS.map((r) => r.label));
    // 項目はアイコン + 説明(説明は下の説明欄へ。title は使わない)
    for (const b of menu()!.querySelectorAll('button')) {
      expect(b.querySelector('[data-pkc-icon]')).not.toBeNull();
      expect(b.getAttribute('data-pkc-hint')).not.toBe('');
    }
    plus.click();
    expect(menu(), '2 度目で閉じない').toBeNull();
  });

  it('🔴 「今日の日付を挿入」: 打つ欄のカーソルの位置に、Ctrl + D と同じ形の今日の日付が入る(本文には書かない)', () => {
    const { q, input, menu, d } = setup();
    input.value = 'AB';
    input.setSelectionRange(1, 1);
    q('[data-pkc-action="open-append-menu"]').click();
    const item = [...menu()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '今日の日付を挿入')!;
    item.click();
    const want = NOW_STAMP_COMMANDS['insert-now-date-weekday']!(new Date());
    expect(input.value).toBe(`A${want}B`);
    expect(d.getState().openBody?.body, '打つ欄に入れるだけのはずが本文が変わった').toBe('本文\n');
    expect(menu(), '選んだのに一覧が残る').toBeNull();
  });

  it('🔴 「現在時刻を挿入」: Ctrl + : と同じ形の時刻が入る', () => {
    const { q, input, menu } = setup();
    input.value = '';
    q('[data-pkc-action="open-append-menu"]').click();
    [...menu()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '現在時刻を挿入')!.click();
    expect(input.value).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it('🔴 「チェック項目(タスク)を挿入」: カーソルの行が `- [ ] ` になる', () => {
    const { q, input, menu } = setup();
    input.value = '牛乳を買う';
    input.setSelectionRange(2, 2);
    q('[data-pkc-action="open-append-menu"]').click();
    [...menu()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'チェック項目(タスク)を挿入')!.click();
    expect(input.value).toBe('- [ ] 牛乳を買う');
  });

  it('🔴 「ファイルを添付」「画像を入れる」: 常設の選ぶ欄を開き、選んだら貼り付けと同じ口で打つ欄のカーソルの位置へ入る', async () => {
    const { q, input, menu, pasteImages, attachFiles } = setup();
    const fileIn = q<HTMLInputElement>('[data-pkc-field="append-file-input"]');
    const imageIn = q<HTMLInputElement>('[data-pkc-field="append-image-input"]');
    expect(imageIn.accept).toBe('image/*');
    const fileClick = vi.spyOn(fileIn, 'click').mockImplementation(() => {});
    const imageClick = vi.spyOn(imageIn, 'click').mockImplementation(() => {});
    q('[data-pkc-action="open-append-menu"]').click();
    [...menu()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'ファイルを添付')!.click();
    expect(fileClick).toHaveBeenCalledTimes(1);
    q('[data-pkc-action="open-append-menu"]').click();
    [...menu()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '画像を入れる')!.click();
    expect(imageClick).toHaveBeenCalledTimes(1);
    input.value = 'ab';
    input.setSelectionRange(1, 1);
    Object.defineProperty(fileIn, 'files', { value: [new File(['%PDF'], '見積.pdf', { type: 'application/pdf' })], configurable: true });
    fileIn.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();
    expect(pasteImages).toHaveBeenCalledTimes(1);
    expect(attachFiles, '打つ欄へ入れずに添付のノートを作った').not.toHaveBeenCalled();
    expect(input.value).toBe('a![見積.pdf](asset:k-見積.pdf)\nb');
  });

  it('⚠ 差し込む口が無い環境では添付へ倒す(無反応にしない)', async () => {
    const { q, attachFiles } = setup({ services: { pasteImages: undefined } });
    const fileIn = q<HTMLInputElement>('[data-pkc-field="append-file-input"]');
    Object.defineProperty(fileIn, 'files', { value: [new File(['x'], 'a.txt')], configurable: true });
    fileIn.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();
    expect(attachFiles).toHaveBeenCalledTimes(1);
  });

  it('🔴 「クリップボードの画像を貼る」: 読めた画像は同じ口で入る / 画像が無い・読めないときは理由を言う', async () => {
    const png = new Blob(['p'], { type: 'image/png' });
    const read = vi.fn(async () => [{ types: ['text/plain', 'image/png'], getType: async () => png }]);
    Object.defineProperty(navigator, 'clipboard', { value: { read }, configurable: true });
    try {
      const { q, input, menu, pasteImages, d } = setup();
      const pick = (): void => {
        q('[data-pkc-action="open-append-menu"]').click();
        [...menu()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'クリップボードの画像を貼る')!.click();
      };
      pick();
      await tick();
      expect(pasteImages).toHaveBeenCalledTimes(1);
      expect(pasteImages.mock.calls[0]![0][0]!.type).toBe('image/png');
      expect(input.value).toContain('](asset:k-image.png)');
      read.mockImplementationOnce(async () => [{ types: ['text/plain'], getType: async () => png }]);
      pick();
      await tick();
      expect(d.getState().error).toBe('クリップボードに画像がありません');
      read.mockImplementationOnce(async () => {
        throw new Error('denied');
      });
      pick();
      await tick();
      expect(d.getState().error).toMatch(/クリップボードを読めませんでした/);
    } finally {
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    }
  });

  it('⚠ 編集中(打つ欄が隠れている)に項目を押しても、隠れた欄へ字を入れずに理由を言う', () => {
    const { q, d, input, root } = setup();
    input.value = '打ちかけ';
    q('[data-pkc-action="open-append-menu"]').click();
    const item = root.querySelector<HTMLButtonElement>('[data-pkc-region="context-menu"] [data-pkc-append-op="date"]')!;
    d.dispatch({ type: 'START_EDIT' });
    expect(input.closest('[hidden]'), '編集中なのに打つ欄が出ている(この検査の前提)').not.toBeNull();
    item.click();
    expect(input.value).toBe('打ちかけ');
    expect(d.getState().error).toBe('追記欄が出ているときに使ってください');
  });

  it('🔴 「タスクセットを展開」は既存の受け手へ(一覧の項目のボタンが expand-task-set を持つ)', () => {
    const { q, menu } = setup();
    q('[data-pkc-action="open-append-menu"]').click();
    const item = [...menu()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'タスクセットを展開')!;
    expect(item.getAttribute('data-pkc-action')).toBe('expand-task-set');
  });
});

describe('音声入力(#2170 段 1)', () => {
  it('⚠ 音声認識の無いブラウザでは出さない(押しても何も起きないボタンを作らない)', () => {
    expect(dictationSupported(window)).toBe(false);
    const { q } = setup();
    expect(q('[data-pkc-action="append-voice"]').hidden).toBe(true);
  });

  it('🔴 押すと聞き始め(aria-pressed)、確定した字が打つ欄のカーソルの位置に入り、もう一度押すと止まる', async () => {
    const { q, input } = setup({ voice: true });
    const voice = q<HTMLButtonElement>('[data-pkc-action="append-voice"]');
    expect(voice.hidden).toBe(false);
    voice.click();
    const rec = FakeRecognition.last!;
    expect(rec.started).toBe(true);
    expect(rec.interimResults, '途中の字まで入れると打つ欄が揺れる').toBe(false);
    expect(voice.getAttribute('aria-pressed')).toBe('true');
    input.value = '前後';
    input.setSelectionRange(1, 1);
    rec.say('こんにちは');
    expect(input.value).toBe('前こんにちは後');
    // 🔴 止めた**後に**届く最後の一言も入る(押してすぐ捨てない)
    rec.finalOnStop = '最後';
    voice.click();
    expect(rec.stopped).toBe(true);
    expect(rec.aborted, '押して止めたのに、最後の字を捨てる止め方をした').toBe(false);
    expect(voice.getAttribute('aria-pressed')).toBe('false');
    await tick();
    expect(input.value).toBe('前こんにちは最後後');
  });

  it('🔴 止める途中(最後の字を待っている間)にもう一度押すと、新しく聞き始める(押しても何も起きない間を作らない)', async () => {
    const { q } = setup({ voice: true });
    const voice = q<HTMLButtonElement>('[data-pkc-action="append-voice"]');
    voice.click();
    const first = FakeRecognition.last!;
    first.hang = true;
    voice.click();
    await tick();
    voice.click();
    expect(FakeRecognition.last, '2 度目の聞き始めが起きない').not.toBe(first);
    expect(FakeRecognition.last!.started).toBe(true);
    expect(voice.getAttribute('aria-pressed')).toBe('true');
  });

  it('⚠ 終わりが来ないブラウザでも、止めてから一定の時間で打ち切る(onEnd は 1 回だけ)', () => {
    vi.useFakeTimers();
    (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = FakeRecognition;
    const onEnd = vi.fn();
    const s = startDictation(window, 'ja-JP', { onText: () => {}, onEnd, onError: () => {} })!;
    FakeRecognition.last!.hang = true;
    s.stop();
    vi.advanceTimersByTime(STOP_GRACE_MS - 1);
    expect(onEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    s.abort();
    s.stop();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('🔴 聞いている間に別のノートへ移ったらすぐ止める(最後の字も捨てる)・遅れて届いた字は別のノートの欄へ入れない', () => {
    const { q, d, input } = setup({ voice: true });
    q('[data-pkc-action="append-voice"]').click();
    const rec = FakeRecognition.last!;
    // ⚠ 止めると受け口が外れるので、届く口を先に握っておく(ブラウザが遅れて届ける字の代わり)
    const late = rec.onresult!;
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'n2' });
    expect(rec.aborted, '移ったのに止めない(または最後の字を待つ止め方をした)').toBe(true);
    expect(q('[data-pkc-action="append-voice"]').getAttribute('aria-pressed')).toBe('false');
    // 🔴 n2 の追記欄が出た後に、n1 で聞いた字が遅れて届いても入れない(ノートの門 ── 欄が出ているかだけでは足りない)
    d.dispatch({ type: 'BODY_LOADED', lid: 'n2', body: 'b\n' });
    expect(input.closest('[hidden]'), 'n2 の追記欄が出ていない(この検査の前提)').toBeNull();
    late({ resultIndex: 0, results: [Object.assign([{ transcript: '入ってはいけない' }], { isFinal: true })] });
    expect(input.value).not.toContain('入ってはいけない');
  });

  it('🔴 聞いている間に編集を始めたら止める', () => {
    const { q, d } = setup({ voice: true });
    q('[data-pkc-action="append-voice"]').click();
    d.dispatch({ type: 'START_EDIT' });
    expect(FakeRecognition.last!.aborted).toBe(true);
  });

  it('🔴 止まったら状態の見張りを外す(聞くたびに見張りが増えない)', async () => {
    const { q, d } = setup({ voice: true });
    const orig = d.onState.bind(d);
    let live = 0;
    vi.spyOn(d, 'onState').mockImplementation((fn) => {
      live += 1;
      const off = orig(fn);
      return () => {
        live -= 1;
        off();
      };
    });
    const voice = q<HTMLButtonElement>('[data-pkc-action="append-voice"]');
    for (let i = 0; i < 3; i += 1) {
      voice.click();
      expect(live, '聞いている間の見張りが 1 つでない').toBe(1);
      voice.click();
      await tick();
      expect(live, `止まったのに見張りが残る(${String(i + 1)} 回目)`).toBe(0);
    }
  });

  it('⚠ 別の欄で打っている間に届いた字は、焦点を奪わずに追記欄へ入れる', () => {
    const { q, input, root } = setup({ voice: true });
    q('[data-pkc-action="append-voice"]').click();
    const other = document.createElement('input');
    root.append(other);
    other.focus();
    input.value = 'ab';
    input.setSelectionRange(1, 1);
    FakeRecognition.last!.say('声');
    expect(input.value).toBe('a声b');
    expect(document.activeElement, '打っていた欄から焦点を奪った').toBe(other);
  });

  it('🔴 断られた理由は黙らずに言う(マイクの許可)', () => {
    const { q, d } = setup({ voice: true });
    q('[data-pkc-action="append-voice"]').click();
    FakeRecognition.last!.onerror?.({ error: 'not-allowed' });
    expect(d.getState().error).toBe(dictationErrorMessage('not-allowed'));
    expect(dictationErrorMessage('not-allowed')).toMatch(/許可/);
  });
});
