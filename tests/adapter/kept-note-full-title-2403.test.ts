/**
 * 🔴 **「直前の操作」に、切らない題名を写す**(#2403 / 外部レビュー Q-084 の小さい方)。
 *
 * 直す前は、画面の下の知らせで 24 字に切った題名(`rename-undo.ts` の `SHOW_MAX`)が、そのまま「メッセージ」の「直前の操作」にも
 * 写った ── 長い題名だと前の題名が読めず、打ち直す手がかりが無かった(部品 1 回)。
 * 見る物: 画面の下の知らせは 24 字のまま / 「直前の操作」の字は題名を全部持つ / 対照: 短い題名は今までと同じ字。
 * ⚠ 題名の変更を履歴に残す案(大きい方)は、ここでは作らない。⚠ 詳細メッセージ画面・「最近のメッセージ」の伏せ字は変えない。
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { snapshotKeptActions } from '../../src/adapter/ui/render/message-entry';
import { clearRenameOffer, renameOfferingUndo } from '../../src/adapter/ui/render/rename-undo';
import { FULL_NOTICE_TEXT_LIMIT, fullNoticeText, rememberFullNoticeText, resetFullNoticeTexts } from '../../src/adapter/ui/render/notice-full-text';
import { readFileSync } from 'node:fs';

function meta(lid: string, title: string): EntryMeta {
  return { lid, title, archetype: 'text', createdAt: null, updatedAt: null, entryOrder: 1, status: null, date: null, archived: false, bodyChars: null };
}

const LONG_FROM = '二〇二六年の春に向けた、家の片付けと引っ越しの段取りをまとめた長いメモ';
const LONG_TO = '引っ越しの段取り(春)';

afterEach(() => {
  clearRenameOffer();
  resetFullNoticeTexts();
  document.body.innerHTML = '';
});

/** 画面の下の札(main.ts が字を書く `status-text` と、押し口 `status-undo`)。 */
function statusWith(text: string): HTMLElement {
  const status = document.createElement('div');
  const t = document.createElement('span');
  t.setAttribute('data-pkc-field', 'status-text');
  t.textContent = text;
  const b = document.createElement('button');
  b.setAttribute('data-pkc-field', 'status-undo');
  b.setAttribute('data-pkc-action', 'undo-rename');
  b.textContent = '元に戻す';
  status.append(t, b);
  document.body.append(status);
  return status;
}

function rename(from: string, to: string): Dispatcher {
  const d = new Dispatcher();
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('a', from)], relations: [] });
  renameOfferingUndo(d, 'a', () => d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: to }));
  return d;
}

describe('#2403 「直前の操作」の題名を切らない', () => {
  it('🔴 長い題名: 画面の下は 24 字で切り、「直前の操作」は全部書く', () => {
    expect([...LONG_FROM].length, '前提: 24 字より長い').toBeGreaterThan(24);
    const d = rename(LONG_FROM, LONG_TO);
    const shown = d.getState().notice ?? '';
    expect(shown, '画面の下の知らせが切られていない(1 行が溢れる)').toContain('…');
    expect(shown).not.toContain(LONG_FROM);
    const kept = snapshotKeptActions(statusWith(shown));
    expect(kept).toHaveLength(1);
    expect(kept[0]?.note, '「直前の操作」の題名が切れたまま').toBe(`題名を「${LONG_FROM}」から「${LONG_TO}」に変えました`);
  });

  it('対照: 短い題名は今までと同じ字', () => {
    const d = rename('買い物', '買い物メモ');
    const shown = d.getState().notice ?? '';
    expect(shown).toBe('題名を「買い物」から「買い物メモ」に変えました');
    expect(snapshotKeptActions(statusWith(shown))[0]?.note).toBe(shown);
  });

  it('対照: 対を置いていない知らせの字はそのまま(ほかの知らせに触らない)', () => {
    rename(LONG_FROM, LONG_TO);
    const other = '「…」をゴミ箱へ移しました';
    expect(snapshotKeptActions(statusWith(other))[0]?.note).toBe(other);
  });

  it('器は小さく持つ(古い物から捨てる)', () => {
    for (let i = 0; i <= FULL_NOTICE_TEXT_LIMIT; i++) rememberFullNoticeText(`短 ${i}`, `長い ${i}`);
    expect(fullNoticeText('短 0'), '古い物が残り続ける').toBe('短 0');
    expect(fullNoticeText(`短 ${FULL_NOTICE_TEXT_LIMIT}`)).toBe(`長い ${FULL_NOTICE_TEXT_LIMIT}`);
  });

  it('🔴 「直前の操作」の字は 1 行で切らずに折り返す(長い題名が読める)', () => {
    const css = readFileSync('src/styles/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /\[data-pkc-field='popover-kept-note'\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule, '前提: 規則が見つかる').toContain('color');
    expect(rule, '1 行で切ったまま').not.toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/);
  });
});
