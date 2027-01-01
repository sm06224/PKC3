/** @vitest-environment happy-dom */
/**
 * 🔴 同じ題名の候補に、本文が最初に分かれる所を出す(#2442 / 外部レビュー Q-092)── 画面側。
 * 見る物:
 * - 読む本文: 同じ題名の仲間全部(候補に出ていない仲間も)、自分は除く。読んだ本文は憶えて、2 回目は待たずに返す
 * - `@` の小窓: 2 段の行の下に 3 段目の字。1 段の行には出さない
 * - 「ノートリンクを挿入」: 行に字が入る。読み終わる前に打ち直したら古い字は捨てる
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { bindInlineComplete, type CompleteItem } from '../../src/adapter/ui/render/inline-complete';
import { pickEntryInApp } from '../../src/adapter/ui/render/app-dialog';
import {
  clearSameTitleDetailCache,
  SAME_TITLE_DETAIL_MAX,
  sameTitleDetails,
} from '../../src/adapter/ui/actions/same-title-detail';
import { entryPickRows } from '../../src/features/entry-ref/entry-pick';

const meta = (lid: string, title: string, entryOrder: number, updatedAt = '2026-12-29 10:00:00'): EntryMeta => ({
  lid, title, archetype: 'text', createdAt: null, updatedAt, entryOrder,
  status: null, date: null, archived: false, bodyChars: 7,
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => clearSameTitleDetailCache());

describe('#2442 読む本文と、憶えること', () => {
  const bodies: Record<string, string> = { a: '日時: 1\n場所: X', b: '日時: 2\n場所: X', c: '日時: 2\n場所: Y', self: '日時: 9' };
  const metas = new Map<string, EntryMeta>([
    ['a', meta('a', '議事録', 1)],
    ['b', meta('b', '議事録', 2)],
    ['c', meta('c', '議事録', 3)],
    ['self', meta('self', '議事録', 0)],
    ['x', meta('x', '索引', 4)],
  ]);

  it('🔴 候補に出ていない仲間も読み、自分は読まない。字は決まった順で比べた物', async () => {
    const read: string[] = [];
    const readBody = (lid: string): Promise<string | null> => {
      read.push(lid);
      return Promise.resolve(bodies[lid] ?? null);
    };
    // 出ている行は b だけ(a と c は候補に出ていない仲間)
    const rows = [{ lid: 'b', title: '議事録', sameTitle: true }];
    const got = sameTitleDetails(metas, rows, 'self', readBody);
    expect(got, '初めは読むので待つ').toBeInstanceOf(Promise);
    const m = await got;
    expect(read.sort()).toEqual(['a', 'b', 'c']);
    expect(m.get('b')).toBe('違う行: 「日時: 2」');
    expect(m.get('a')).toBe('違う行: 「日時: 1」');
  });

  it('🔴 2 回目は憶えた本文で、待たずに返す。更新日時が変わった仲間だけ読み直す', async () => {
    const read: string[] = [];
    const readBody = (lid: string): Promise<string | null> => {
      read.push(lid);
      return Promise.resolve(bodies[lid] ?? null);
    };
    const rows = [{ lid: 'a', title: '議事録', sameTitle: true }];
    await sameTitleDetails(metas, rows, 'self', readBody);
    read.length = 0;
    const again = sameTitleDetails(metas, rows, 'self', readBody);
    expect(again).toBeInstanceOf(Map);
    expect(read).toEqual([]);
    const changed = new Map(metas);
    changed.set('c', meta('c', '議事録', 3, '2026-12-29 11:00:00'));
    await sameTitleDetails(changed, rows, 'self', readBody);
    expect(read).toEqual(['c']);
  });

  it('読めなかった本文は憶えず、次に読み直す(その回は字を出さない)', async () => {
    let fail = true;
    const readBody = (lid: string): Promise<string | null> =>
      fail && lid === 'b' ? Promise.reject(new Error('x')) : Promise.resolve(bodies[lid] ?? null);
    const two = new Map([...metas].filter(([k]) => k === 'a' || k === 'b'));
    const m1 = await sameTitleDetails(two, [{ lid: 'a', title: '議事録', sameTitle: true }], null, readBody);
    expect(m1.size).toBe(0);
    fail = false;
    const m2 = await sameTitleDetails(two, [{ lid: 'a', title: '議事録', sameTitle: true }], null, readBody);
    expect(m2.get('a')).toBe('違う行: 「日時: 1」');
  });

  it('同じ題名の行が無ければ読まない / 仲間が多すぎる題名は読まずに字も出さない', () => {
    const read: string[] = [];
    const readBody = (lid: string): Promise<string | null> => {
      read.push(lid);
      return Promise.resolve('x');
    };
    expect(sameTitleDetails(metas, [{ lid: 'x', title: '索引' }], null, readBody)).toBeInstanceOf(Map);
    const many = new Map<string, EntryMeta>();
    for (let i = 0; i <= SAME_TITLE_DETAIL_MAX; i++) many.set(`m${String(i)}`, meta(`m${String(i)}`, '', i));
    const got = sameTitleDetails(many, [{ lid: 'm0', title: '', sameTitle: true }], null, readBody);
    expect(got).toBeInstanceOf(Map);
    expect((got as Map<string, string>).size).toBe(0);
    expect(read).toEqual([]);
  });
});

describe('#2442 @ の小窓', () => {
  it('🔴 2 段の行の下に 3 段目の字。1 段の行には出さない', () => {
    document.body.innerHTML = '';
    const root = document.createElement('div');
    root.innerHTML = '<div data-pkc-region="detail"><textarea data-pkc-field="editor-body"></textarea></div>';
    document.body.append(root);
    const list: CompleteItem[] = [
      { title: '議事録', sub: 'ノート・1/2 件目', stacked: true, detail: '違う行: 「日時: 1」', accept: () => undefined },
      { title: '索引', sub: 'ノート', detail: '出さない', accept: () => undefined },
    ];
    const unbind = bindInlineComplete(root, { items: () => list });
    const ta = root.querySelector('textarea')!;
    ta.focus();
    ta.value = '@議';
    ta.setSelectionRange(2, 2);
    ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
    const rows = [...root.querySelectorAll('[data-pkc-field="inline-complete-item"]')];
    expect(rows.length).toBe(2);
    expect(rows[0]!.querySelector('[data-pkc-field="inline-complete-detail"]')?.textContent).toBe('違う行: 「日時: 1」');
    expect(rows[1]!.querySelector('[data-pkc-field="inline-complete-detail"]')).toBeNull();
    unbind();
  });

  it('CSS: 3 段目は控えめな字で、切らずに折り返す', () => {
    const css = readFileSync('src/styles/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /\[data-pkc-field='inline-complete-detail'\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/color:\s*var\(--muted\)/);
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule).not.toMatch(/text-overflow/);
  });
});

describe('#2442 ノートリンクを挿入', () => {
  const metas = new Map<string, EntryMeta>([
    ['a', meta('a', '議事録', 1)],
    ['b', meta('b', '議事録', 2)],
  ]);
  const order = ['a', 'b'];
  const openDialog = (): HTMLElement | null => document.querySelector('[data-pkc-field="entry-pick-list"]')?.closest('dialog, [role="dialog"], [data-pkc-region]') as HTMLElement | null;
  const details = (): string[] =>
    [...document.querySelectorAll('[data-pkc-field="entry-pick-detail"]')].map((d) => d.textContent ?? '');

  it('🔴 同じ題名の行に、本文が最初に分かれる所が入る', async () => {
    document.body.innerHTML = '';
    const host = document.createElement('div');
    document.body.append(host);
    const done = pickEntryInApp(host, (q) => ({ items: entryPickRows(metas, order, q, null), note: '' }), {
      details: () => Promise.resolve(new Map([['a', '違う行: 「日時: 1」'], ['b', '違う行: 「日時: 2」']])),
    });
    await flush();
    expect(details()).toEqual(['違う行: 「日時: 1」', '違う行: 「日時: 2」']);
    expect(openDialog()).not.toBeNull();
    document.querySelector<HTMLElement>('[data-pkc-field="dialog-cancel"]')?.click();
    expect(await done).toBeNull();
  });

  it('🔴 読み終わる前に打ち直したら、古い字は入れない', async () => {
    document.body.innerHTML = '';
    const host = document.createElement('div');
    document.body.append(host);
    let release: (m: Map<string, string>) => void = () => undefined;
    let calls = 0;
    const done = pickEntryInApp(host, (q) => ({ items: entryPickRows(metas, order, q, null), note: '' }), {
      details: () => {
        calls += 1;
        return calls === 1
          ? new Promise<Map<string, string>>((r) => { release = r; })
          : new Map([['a', '新しい字']]);
      },
    });
    await flush();
    const input = document.querySelector<HTMLInputElement>('[data-pkc-field="entry-pick-filter"]')!;
    input.value = '議';
    input.dispatchEvent(new Event('input'));
    release(new Map([['a', '古い字']]));
    await flush();
    expect(details()).toEqual(['新しい字']);
    document.querySelector<HTMLElement>('[data-pkc-field="dialog-cancel"]')?.click();
    await done;
  });
});
