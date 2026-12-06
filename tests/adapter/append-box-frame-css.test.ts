/**
 * 追記欄の枠(#1890)の CSS 規則を pin する。幅と折り返しは実ブラウザでしか測れない(happy-dom は 0)ので、
 * ここでは「規則が在る」ことをコメントを剥がした CSS から見る(#496 の再発防止: 追記先の幅を中身で決めない)。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync('src/styles/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** 指定の selector だけを書いた規則の本体(複数あれば連結)。 */
function body(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  for (const m of css.matchAll(re)) out.push(m[1]!);
  return out.join('\n');
}

describe('追記欄の枠 (#1890)', () => {
  it('追記先の幅は固定 + 最大幅 + 縮み可 + 省略表示(#496 の再発防止)', () => {
    const b = body("[data-pkc-field='append-target']");
    expect(b).toMatch(/\bwidth:\s*18em/);
    expect(b).toMatch(/max-width:\s*100%/);
    expect(b).toMatch(/min-width:\s*0/);
    expect(b).toMatch(/text-overflow:\s*ellipsis/);
    expect(b, '内容依存の幅にしてはならない').not.toMatch(/max-content|fit-content/);
  });

  it('枠が線を持ち、フォーカスの輪郭は枠(:focus-within)で見せる', () => {
    expect(body("[data-pkc-field='append-form']")).toMatch(/border:\s*1px solid/);
    expect(body("[data-pkc-field='append-form']:focus-within")).toMatch(/border-color:\s*var\(--neon\)/);
    expect(body("[data-pkc-field='append-input'][data-pkc-field]:focus-visible")).toMatch(/outline:\s*none/);
  });

  /**
   * 🔴 #2170 段 1(標準書 #2177 §2「折り返して段を増やさない」): 下段はどの幅でも 1 段。押す物の右の組は右へ寄る。
   * ⚠ 1 段に収まること自体は実ブラウザの 5 幅(`append-ui.smoke.spec.ts` の `expectStdBar`)が測る。
   */
  it('下段は折り返さず(1 段)、押す物の右の組は右へ寄る', () => {
    expect(body("[data-pkc-field='append-bar']")).toMatch(/flex-wrap:\s*nowrap/);
    expect(body("[data-pkc-field='append-bar']")).not.toMatch(/flex-wrap:\s*wrap/);
    expect(body("[data-pkc-field='append-actions']")).toMatch(/margin-left:\s*auto/);
  });

  /** 🔴 #2170 段 1: カードの作法(紙の地・大きめの角丸・ヘアライン・影)と、段 2 の飾りの土台(`position: relative`)。 */
  it('追記欄はカード(紙の地・角丸・ヘアライン・影・位置づけ)で、器は本文と同じ地', () => {
    const card = body("[data-pkc-field='append-form']");
    expect(card).toMatch(/position:\s*relative/);
    expect(card).toMatch(/background:\s*var\(--surface\)/);
    expect(card).toMatch(/border:\s*1px solid var\(--hairline\)/);
    expect(card).toMatch(/border-radius:\s*calc\(var\(--radius-lg\)/);
    expect(card).toMatch(/box-shadow:/);
    expect(body("[data-pkc-region='append']"), '器が本文と違う地(下の仕切りの箱に見える)').toMatch(/background:\s*var\(--surface\)/);
  });

  /** 🔴 #2170 段 1: 円形の主の送信。空の間は見た目だけ控えめ(押せる)。 */
  it('送信は円形で主の塗り、空の間は淡い(disabled ではない)', () => {
    const send = body("[data-pkc-field='append-bar'] button[data-pkc-action='append-entry']");
    expect(send).toMatch(/border-radius:\s*50%/);
    expect(send).toMatch(/background:\s*var\(--accent\)/);
    expect(body("[data-pkc-field='append-bar'] button[data-pkc-action='append-entry'][data-pkc-empty]")).toMatch(/opacity:\s*0\.\d+/);
    // ⚠ 共通の `button` の丈の上限(26px)を外していないと、円が楕円に潰れ、スマホの 36px も切られる(smoke で実測)
    expect(body("[data-pkc-field='append-bar'] button[data-pkc-icon-only]")).toMatch(/max-height:\s*none/);
  });

  /** 🔴 #2170 段 1(標準書 §5): スマホ幅の押す所は 36px 以上。 */
  it('スマホ幅では下段のボタンと追記先が 36px', () => {
    const phone = body("[data-pkc-region='shell'][data-pkc-layout='phone'] [data-pkc-field='append-bar'] button,\n[data-pkc-region='shell'][data-pkc-layout='phone'] [data-pkc-field='append-target']");
    expect(phone).toMatch(/min-height:\s*36px/);
  });

  /** 🔴 台帳 #1443 の残り(Gemini 設計の 3): 追記先は丸いバッジ(ピル)で見せ、見出しを選んでいるときだけ色が付く。 */
  it('追記先は丸いバッジで、見出しを選んでいる間だけ色(アクセント)が付く', () => {
    const b = body("[data-pkc-field='append-target']");
    expect(b).toMatch(/border-radius:\s*999px/);
    expect(body("[data-pkc-field='append-target'][data-pkc-target-chosen]")).toMatch(/border-color:\s*var\(--accent\)/);
    // 幅の固定(#496)は崩さない
    expect(b).toMatch(/\bwidth:\s*18em/);
  });
});
