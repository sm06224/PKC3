/** @vitest-environment happy-dom */
/**
 * 🔴 **台帳 #1852「入れる前に確かめる物」の実装**(#1163 の依頼 182・237・261・310・332)。
 *
 * - 182 = A  「ノートを作る」の既定を `Alt+N` へ(`Ctrl+N` はブラウザが取る)。mac の `Option+N`(Dead キー)でも効く
 * - 261 / 310 = A  記号のキーは**刻印**で読む(日本語配列の `]` の刻印のキーで「字下げ Ctrl+]」)。
 *                  変える前に自分で割り当てた記号のキー(位置で保存)は、同じキーで効き続ける
 * - 237 = A  スマホ用画面の編集中: 書式のボタンは 1 段 / 下の保存・やめるは出さない
 *            (#2177 段 1 で「…」の開閉をやめ、幅で「その他」の一覧へ回す方式に揃えた。最後まで残すのは同じ 5 つ)
 *
 * ⚠ 守っていない物:実ブラウザ・実機の日本語配列での打鍵(合成 event で、刻印と位置の食い違いを再現する)。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { blocksFor, decl, stripComments } from '../helpers/css-blocks';
import { KeymapStore } from '../../src/adapter/ui/render/keymap';
import {
  KEY_COMMANDS,
  baseKeyOf,
  chordOf,
  chordToString,
  findCommand,
  matchCommand,
  matchPositionCommand,
  positionChordOf,
  defaultBindings,
  type KeyContext,
} from '../../src/features/keymap';
import { COMPACT_BAR_OPS, buildFormatBar } from '../../src/adapter/ui/render/format-bar';
import { FORMAT_BAR_FOLD_ORDER } from '../../src/features/markdown/format-bar-layout';

type Init = { key: string; code: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean };
const ev = (i: Init) => ({
  key: i.key,
  code: i.code,
  ctrlKey: i.ctrlKey ?? false,
  metaKey: i.metaKey ?? false,
  altKey: i.altKey ?? false,
  shiftKey: i.shiftKey ?? false,
});
const chordStr = (i: Init, mac = false): string | null => {
  const c = chordOf(ev(i), mac);
  return c === null ? null : chordToString(c);
};

function fakeStorage(initial?: Record<string, unknown>) {
  const map = new Map<string, string>();
  if (initial !== undefined) map.set('pkc3.keymap', JSON.stringify(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe('182 = A: ノートを作るの既定は Alt+N', () => {
  it('🔴 既定が Alt+N で、その打鍵で「ノートを作る」に当たる', () => {
    expect(findCommand('create-entry')?.defaults).toEqual(['Alt+N']);
    expect(matchCommand(chordOf(ev({ key: 'n', code: 'KeyN', altKey: true })), 'global', defaultBindings())).toBe('create-entry');
    // 対照群: 前の既定(Ctrl+N)はもう当たらない
    expect(matchCommand(chordOf(ev({ key: 'n', code: 'KeyN', ctrlKey: true })), 'global', defaultBindings())).toBeNull();
  });

  it('🔴 mac の Option+N(key は Dead)でも読める ── 読めないと既定が mac で死ぬ', () => {
    expect(chordStr({ key: 'Dead', code: 'KeyN', altKey: true }, true)).toBe('Alt+N');
    expect(chordStr({ key: 'Dead', code: 'Digit5', altKey: true }, true)).toBe('Alt+5');
    // 対照群: Alt の無い Dead(アクセント記号を打つだけ)と、字のキーでない Dead は今までどおり読まない
    expect(chordStr({ key: 'Dead', code: 'KeyN' })).toBeNull();
    expect(chordStr({ key: 'Dead', code: 'Equal', altKey: true })).toBeNull();
    // 対照群: 修飾キー単独は読まない
    expect(chordStr({ key: 'Alt', code: 'AltLeft', altKey: true })).toBeNull();
  });

  it('🔴 Alt+N は他の操作の既定と重ならない', () => {
    const owners = KEY_COMMANDS.filter((c) => c.defaults.includes('Alt+N')).map((c) => c.id);
    expect(owners).toEqual(['create-entry']);
  });
});

describe('261 / 310 = A: 記号のキーは刻印で読む', () => {
  // 日本語配列の記号のキー(`code` は US 配列の位置の名前。`key` が刻印)
  const JIS_CLOSE = { key: ']', code: 'Backslash' }; // `]` の刻印のキー
  const JIS_OPEN = { key: '[', code: 'BracketRight' }; // `[` の刻印のキー
  const JIS_AT = { key: '@', code: 'BracketLeft' };
  const JIS_YEN = { key: '¥', code: 'IntlYen' };
  const JIS_RO = { key: '\\', code: 'IntlRo' };

  it('🔴 日本語配列: `]` の刻印のキーは BracketRight、`[` の刻印のキーは BracketLeft(画面の字と一致)', () => {
    expect(chordStr({ ...JIS_CLOSE, ctrlKey: true })).toBe('Mod+BracketRight');
    expect(chordStr({ ...JIS_OPEN, ctrlKey: true })).toBe('Mod+BracketLeft');
    // 直す前(位置で読む)の答えは取り違えていた ── 対照群として残す
    expect(chordToString(positionChordOf(ev({ ...JIS_CLOSE, ctrlKey: true }), false)!)).toBe('Mod+Backslash');
    expect(chordToString(positionChordOf(ev({ ...JIS_OPEN, ctrlKey: true }), false)!)).toBe('Mod+BracketRight');
  });

  it('🔴 画面に「字下げ Ctrl+]」と出る操作が、`]` の刻印のキーで動く', () => {
    const indent = KEY_COMMANDS.find((c) => c.defaults.includes('Mod+BracketRight'));
    expect(indent, '前提: Ctrl+] を既定に持つ操作が在る').toBeDefined();
    const ctx: KeyContext = indent!.contexts[0]!;
    const hit = matchCommand(chordOf(ev({ ...JIS_CLOSE, ctrlKey: true })), ctx, defaultBindings());
    expect(hit, '`]` の刻印のキーで字下げに当たらない').toBe(indent!.id);
    // ⚠ 直す前に「Ctrl+]」で畳まれた左のペイン(`Mod+Backslash`)には当たらない
    const fold = KEY_COMMANDS.find((c) => c.defaults.includes('Mod+Backslash'));
    expect(hit).not.toBe(fold?.id);
  });

  it('🔴 日本語配列の `@` `¥` `\\`', () => {
    expect(chordStr({ ...JIS_AT, altKey: true })).toBe('Alt+@');
    // `¥` と `\` の刻印のキーは、今までも Backslash の仲間(既定の Ctrl+\\ が押せる)
    expect(chordStr({ ...JIS_YEN, ctrlKey: true })).toBe('Mod+Backslash');
    expect(chordStr({ ...JIS_RO, ctrlKey: true })).toBe('Mod+Backslash');
  });

  it('対照群: US 配列は今までと同じ(位置と刻印が同じ)', () => {
    expect(chordStr({ key: ']', code: 'BracketRight', ctrlKey: true })).toBe('Mod+BracketRight');
    expect(chordStr({ key: '[', code: 'BracketLeft', ctrlKey: true })).toBe('Mod+BracketLeft');
    expect(chordStr({ key: '/', code: 'Slash', ctrlKey: true })).toBe('Mod+Slash');
    expect(chordStr({ key: '?', code: 'Slash', ctrlKey: true, shiftKey: true })).toBe('Mod+Shift+Slash');
    expect(chordStr({ key: ',', code: 'Comma', ctrlKey: true })).toBe('Mod+Comma');
  });

  it('対照群: 英字と数字は位置のまま(日本語入力中でも効かせる)。ドイツ語配列の Y/Z も入れ替えない', () => {
    // ドイツ語配列: `Z` の刻印のキーの code は KeyY
    expect(chordStr({ key: 'z', code: 'KeyY', ctrlKey: true })).toBe('Mod+Y');
    expect(chordStr({ key: 'q', code: 'KeyA', ctrlKey: true })).toBe('Mod+A'); // AZERTY
    expect(chordStr({ key: 'á', code: 'Digit5', ctrlKey: true })).toBe('Mod+5');
    // 日本語入力中(key が Process)でも位置で読める
    expect(chordStr({ key: 'Process', code: 'KeyN', altKey: true })).toBe('Alt+N');
  });

  it('対照群: 印字を読めない打鍵(mac の Option+[ は “)は、位置に落ちる ── 今までどおり', () => {
    expect(chordStr({ key: '“', code: 'BracketLeft', altKey: true }, true)).toBe('Alt+BracketLeft');
    expect(baseKeyOf({ key: '“', code: 'BracketLeft' })).toBe('BracketLeft');
  });

  it('⚠ Shift の字が Shift 無しで出たキー(日本語配列の `:`)は、`;` の割り当てへ寄せない', () => {
    expect(chordStr({ key: ':', code: 'Quote', ctrlKey: true })).toBe('Mod+Quote');
    // 対照群: `;` の刻印のキーは Semicolon
    expect(chordStr({ key: ';', code: 'Semicolon', ctrlKey: true })).toBe('Mod+Semicolon');
  });
});

describe('261 / 310 の互換: 変える前に自分で割り当てた記号のキー(位置で保存)は同じキーで効き続ける', () => {
  const ctx = (id: string): KeyContext => findCommand(id)!.contexts[0]!;
  // 日本語配列の `@` の刻印のキー(code BracketLeft)を、前の版で「Ctrl+Alt+そのキー」として割り当てた人
  const JIS_AT = { key: '@', code: 'BracketLeft', ctrlKey: true, altKey: true };

  it('🔴 位置で保存した割り当てが、刻印で読んでも当たらなかったとき、同じ物理キーで効く', () => {
    const store = new KeymapStore(fakeStorage({ 'add-tag': ['Mod+Alt+BracketLeft'] }));
    expect(store.getBindings()['add-tag']).toEqual(['Mod+Alt+BracketLeft']);
    expect(chordStr(JIS_AT), '前提: 刻印では別の和音になる').toBe('Mod+Alt+@');
    expect(store.match(ev(JIS_AT), ctx('add-tag'))).toBe('add-tag');
  });

  it('対照群: 既定の割り当ては位置では当てない(画面の字と押すキーのずれが戻る)', () => {
    const store = new KeymapStore(fakeStorage());
    // 既定 `Alt+BracketLeft`(左のペインを畳む)は、日本語配列の `@` のキー(位置は BracketLeft)では動かない
    const fold = KEY_COMMANDS.find((c) => c.defaults.includes('Alt+BracketLeft'))!;
    expect(store.match(ev({ key: '@', code: 'BracketLeft', altKey: true }), fold.contexts[0]!)).toBeNull();
    // 刻印の `[` のキー(位置は BracketRight)で動く
    expect(store.match(ev({ key: '[', code: 'BracketRight', altKey: true }), fold.contexts[0]!)).toBe(fold.id);
  });

  it('対照群: US 配列(刻印と位置が同じ)では読み直しが起きない', () => {
    const b = { 'add-tag': ['Mod+Alt+BracketLeft'] };
    const e = ev({ key: '[', code: 'BracketLeft', ctrlKey: true, altKey: true });
    expect(matchPositionCommand(positionChordOf(e, false), chordOf(e, false), ctx('add-tag'), { ...defaultBindings(), ...b })).toBeNull();
  });

  it('対照群: 英字・数字の割り当ては位置で読み直さない(記号のキーだけ)', () => {
    const b = { ...defaultBindings(), 'add-tag': ['Mod+Alt+Q'] };
    // AZERTY の `A` の刻印のキー(code KeyQ ではなく KeyA)── 位置は Mod+Alt+A で、そもそも記号ではない
    const e = ev({ key: 'a', code: 'KeyQ', ctrlKey: true, altKey: true });
    expect(matchPositionCommand(positionChordOf(e, false), chordOf(e, false), ctx('add-tag'), b)).toBeNull();
  });
});

describe('237 = A: 狭い画面の編集で、書式のボタンを 1 段にまとめる', () => {
  const bar = buildFormatBar();
  const more = bar.querySelector<HTMLButtonElement>(':scope > button[data-pkc-action="open-format-more"]');

  it('🔴 「その他」が 1 つ在り、書式のボタンの後ろ(字数の枠の手前)にある。押すと一覧(aria-haspopup)', () => {
    expect(more, '「その他」が無い').not.toBeNull();
    expect(more!.nextElementSibling?.getAttribute('data-pkc-field')).toBe('format-more-source');
    expect(bar.lastElementChild?.getAttribute('data-pkc-field')).toBe('edit-stats');
    expect(more!.getAttribute('aria-haspopup')).toBe('menu');
    expect(more!.getAttribute('aria-label') ?? '', '読み上げで名前が無い').not.toBe('');
    // 開閉の「…」はもう無い(2 つの道を並べない)
    expect(bar.querySelector('[data-pkc-field="format-more"]')).toBeNull();
  });

  it('🔴 幅が足りないとき最後まで残すのは太字 / 斜体 / 箇条書き / チェック / リンクの 5 つ(回す順の末尾)', () => {
    expect([...COMPACT_BAR_OPS].sort()).toEqual(['bold', 'italic', 'link', 'task', 'ul']);
    expect(FORMAT_BAR_FOLD_ORDER.slice(-5).sort()).toEqual(['op:bold', 'op:italic', 'op:link', 'op:task', 'op:ul']);
    // 日付・テンプレート・置換など、先に聞く道具は「その他」の一覧の元にある(消えていない。スマホも「その他」で届く)
    const inSource = (b: Element): boolean => b.closest('[data-pkc-field="format-more-source"]') !== null;
    for (const a of ['insert-date', 'insert-snippet', 'toggle-replace', 'insert-diagram']) {
      expect(inSource(bar.querySelector(`[data-pkc-action="${a}"]`)!), `${a} が「その他」の元に無い`).toBe(true);
    }
  });

  describe('見た目(CSS)── スマホ用画面のときだけ当たる', () => {
    const css = stripComments(readFileSync('src/styles/app.css', 'utf-8'));
    const SHELL = `[data-pkc-region='shell'][data-pkc-layout='phone']`;

    it('🔴 帯はどの幅でも 1 段(折り返さない)。開いて折り返す古い規則は無い', () => {
      expect(blocksFor(css, `[data-pkc-region='format-bar']`).join(' ')).toMatch(decl('flex-wrap', 'nowrap'));
      expect(css).not.toMatch(/data-pkc-more-open/);
      expect(css).not.toMatch(/data-pkc-format-more-item/);
    });

    it('🔴 編集中は、下(追記欄の場所)の保存 / やめるの帯を出さない(スマホ用画面だけ)', () => {
      expect(blocksFor(css, `${SHELL} [data-pkc-region='append'][data-pkc-lock-editing]`).join(' ')).toMatch(decl('display', 'none'));
    });
  });
});
