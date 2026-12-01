/**
 * 🔴 ノートを画像でコピー / PNG で書き出す ── 押してから届けるまで(#2132)。
 * 断る(編集中・フォルダ・前の回の途中)、コピーの成功とファイルへの退避、1 枚 / つなぐ / ZIP / やめる、描けなかったとき。
 * ⚠ ノートを開いて待つ道は PDF と同じ(`runOnNoteView`)── その待ち方は `print-note.test.ts` が見る。
 *
 * @vitest-environment happy-dom
 */
import { isProgressNotice } from '../../src/adapter/ui/render/status-notice';
import { noteImageProgressMessage } from '../../src/features/export/note-image';
import { describe, expect, it, vi } from 'vitest';
import type { AppState, Dispatchable } from '../../src/adapter/state/app-state';
import {
  exportNoteImage,
  NOTE_IMAGE_BUSY,
  noteImageErrorText,
  type NoteImageDeps,
} from '../../src/adapter/ui/actions/export-note-image';
import type { NoteImageCapture } from '../../src/adapter/platform/note-image-raster';
import { FOLDER_EXPORT_NOTE } from '../../src/features/entry-actions';
import { printNote } from '../../src/adapter/platform/print-note';

function stateOf(over: Partial<AppState>): AppState {
  return {
    phase: 'ready',
    viewMode: 'detail',
    selectedLid: 'a',
    openBody: { lid: 'a', body: '本文', baseline: '本文' },
    entryMetas: new Map<string, unknown>([
      ['a', { archetype: 'text', title: '議事録' }],
      ['f', { archetype: 'folder', title: '箱' }],
    ]),
    sectionDraft: null,
    ...over,
  } as unknown as AppState;
}

const png = (s: string): Blob => new Blob([s], { type: 'image/png' });

function cap(o: Partial<NoteImageCapture> = {}, pages = 1): NoteImageCapture {
  const images = o.images ?? Array.from({ length: pages }, (_, i) => png(`p${String(i)}`));
  return {
    images,
    joinable: pages > 1,
    scale: 2,
    pageWidth: 794,
    heights: images.map(() => 1123),
    report: { images: images.length, pages, externalImages: 1, frames: 0, missingImages: 0, downscaled: false, sliced: false },
    ...o,
  };
}

function harness(over: Partial<AppState> = {}, capture: () => Promise<NoteImageCapture | null> = async () => cap()) {
  const sent: Dispatchable[] = [];
  const notes: string[] = [];
  const problems: string[] = [];
  const downloads: Array<{ name: string; blob: Blob }> = [];
  const copied: Blob[] = [];
  let copyOk = true;
  let pick: 'join' | 'zip' | null = 'join';
  const deps: NoteImageDeps = {
    getState: () => stateOf(over),
    dispatch: (a) => sent.push(a),
    onState: () => () => {},
    notify: (m, kind) => {
      notes.push(m);
      if (kind === 'problem') problems.push(m);
    },
    setTimer: () => 0,
    clearTimer: () => {},
    capture: vi.fn(capture),
    join: vi.fn(async () => png('joined')),
    copy: vi.fn(async (b: Blob) => {
      copied.push(b);
      return copyOk;
    }),
    download: (name, blob) => downloads.push({ name, blob }),
    pickPages: vi.fn(async () => pick),
    titleOf: (lid) => (lid === 'a' ? '議事録' : ''),
  };
  return {
    deps,
    sent,
    notes,
    problems,
    downloads,
    copied,
    failCopy: () => (copyOk = false),
    choose: (c: 'join' | 'zip' | null) => (pick = c),
    errors: () => sent.filter((a) => a.type === 'OP_FAILED').map((a) => (a as { error: string }).error),
  };
}

describe('exportNoteImage ── コピー', () => {
  it('🔴 1 枚をクリップボードへ入れ、枠にした物の件数を言う(ファイルは落とさない)', async () => {
    const h = harness();
    expect(await exportNoteImage(h.deps, 'a', 'copy')).toBe(true);
    expect(h.copied.length).toBe(1);
    expect(h.downloads.length).toBe(0);
    expect(h.notes).toContain('画像にしています…');
    expect(h.notes.at(-1)).toBe('画像でコピーしました(外部の画像 1 件は枠に置き換えました)');
  });
  it('🔴 入れられない環境では PNG を保存して、そう言う(黙らない)', async () => {
    const h = harness();
    h.failCopy();
    expect(await exportNoteImage(h.deps, 'a', 'copy')).toBe(true);
    expect(h.downloads.map((d) => d.name)).toEqual(['議事録.png']);
    expect(h.notes.at(-1)).toContain('このブラウザでは画像をコピーできないため、「議事録.png」として保存しました');
  });
  it('🔴 複数ページはつないだ 1 枚を入れる。つなげないときは 1 ページ目だけ(そう言う)', async () => {
    const joined = harness({}, async () => cap({}, 3));
    await exportNoteImage(joined.deps, 'a', 'copy');
    expect(joined.deps.join).toHaveBeenCalledTimes(1);
    expect(await joined.copied[0]!.text()).toBe('joined');
    expect(joined.notes.at(-1)).toContain('3 ページを縦につないだ画像でコピーしました');

    const first = harness({}, async () => cap({ joinable: false }, 3));
    await exportNoteImage(first.deps, 'a', 'copy');
    expect(first.deps.join).not.toHaveBeenCalled();
    expect(await first.copied[0]!.text()).toBe('p0');
    expect(first.notes.at(-1)).toContain('1 ページ目を画像でコピーしました(全 3 ページ');
  });
});

describe('exportNoteImage ── PNG で書き出す', () => {
  it('🔴 1 ページなら <題名>.png をそのまま落とす(聞かない)', async () => {
    const h = harness();
    expect(await exportNoteImage(h.deps, 'a', 'png')).toBe(true);
    expect(h.deps.pickPages).not.toHaveBeenCalled();
    expect(h.downloads.map((d) => d.name)).toEqual(['議事録.png']);
    expect(h.notes.at(-1)).toContain('書き出しました: 「議事録.png」 画像 1 枚');
  });
  it('🔴 複数ページは形を聞く ── つなぐ', async () => {
    const h = harness({}, async () => cap({}, 2));
    await exportNoteImage(h.deps, 'a', 'png');
    expect(h.deps.pickPages).toHaveBeenCalledWith(2, true);
    expect(h.downloads.map((d) => d.name)).toEqual(['議事録.png']);
    expect(await h.downloads[0]!.blob.text()).toBe('joined');
  });
  it('🔴 複数ページは形を聞く ── ページごとの ZIP(01.png, 02.png)', async () => {
    const h = harness({}, async () => cap({}, 2));
    h.choose('zip');
    await exportNoteImage(h.deps, 'a', 'png');
    expect(h.downloads.map((d) => d.name)).toEqual(['議事録-png.zip']);
    const bytes = new Uint8Array(await h.downloads[0]!.blob.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(text).toContain('01.png');
    expect(text).toContain('02.png');
    expect(h.notes.at(-1)).toContain('画像 2 枚');
  });
  it('🔴 やめたらファイルを作らない', async () => {
    const h = harness({}, async () => cap({}, 2));
    h.choose(null);
    expect(await exportNoteImage(h.deps, 'a', 'png')).toBe(false);
    expect(h.downloads.length).toBe(0);
    expect(h.notes.at(-1)).toBe('書き出しをやめました(ファイルは作っていません)');
  });
  it('🔴 つなげない(上限を超える)ときは聞かずに ZIP、縦に切った 1 ページも ZIP', async () => {
    const big = harness({}, async () => cap({ joinable: false }, 2));
    await exportNoteImage(big.deps, 'a', 'png');
    expect(big.deps.pickPages).not.toHaveBeenCalled();
    expect(big.downloads.map((d) => d.name)).toEqual(['議事録-png.zip']);

    const sliced = harness({}, async () =>
      cap({ joinable: false, images: [png('a'), png('b')], report: { images: 2, pages: 1, externalImages: 0, frames: 0, missingImages: 0, downscaled: true, sliced: true } }),
    );
    await exportNoteImage(sliced.deps, 'a', 'png');
    expect(sliced.downloads.map((d) => d.name)).toEqual(['議事録-png.zip']);
    expect(sliced.notes.at(-1)).toContain('長いため、縦に分けて保存しました');
  });
});

describe('exportNoteImage ── 断る・失敗', () => {
  it('🔴 編集中は描かずに断る(PDF と同じ字の出口)', async () => {
    const h = harness({ phase: 'editing' } as Partial<AppState>);
    expect(await exportNoteImage(h.deps, 'a', 'png')).toBe(false);
    expect(h.deps.capture).not.toHaveBeenCalled();
    expect(h.errors().length).toBe(1);
    expect(h.errors()[0]).toMatch(/書き出してください$/);
    const c = harness({ phase: 'editing' } as Partial<AppState>);
    await exportNoteImage(c.deps, 'a', 'copy');
    expect(c.errors()[0]).toMatch(/コピーしてください$/);
  });
  it('🔴 フォルダは中のノートが入らないので断る', async () => {
    const h = harness();
    expect(await exportNoteImage(h.deps, 'f', 'copy')).toBe(false);
    expect(h.deps.capture).not.toHaveBeenCalled();
    expect(h.errors()).toEqual([FOLDER_EXPORT_NOTE]);
  });
  it('🔴 PDF の途中に押されたら断る(画面を動かして戻す道を重ねない)', async () => {
    const h = harness();
    let release: () => void = () => {};
    const pdf = printNote({ ...h.deps, print: () => new Promise<void>((r) => (release = r)) }, 'a');
    await new Promise((r) => setTimeout(r, 0));
    expect(await exportNoteImage(h.deps, 'a', 'png')).toBe(false);
    expect(h.errors()).toEqual([NOTE_IMAGE_BUSY]);
    release();
    await pdf;
  });
  it('🔴 描けなかったら理由を言う ── 読み出しを止められた(SecurityError)は PDF を案内する', async () => {
    const h = harness({}, async () => {
      throw new DOMException('tainted', 'SecurityError');
    });
    expect(await exportNoteImage(h.deps, 'a', 'png')).toBe(false);
    expect(h.problems[0]).toContain('「PDF で書き出す」をお使いください');
    expect(noteImageErrorText(new Error('x'))).toBe('画像にできませんでした: x');
    const none = harness({}, async () => null);
    expect(await exportNoteImage(none.deps, 'a', 'copy')).toBe(false);
    expect(none.problems[0]).toContain('画像にできませんでした');
  });

  /**
   * 🔴 #2138 ⑦ ── 始めた後の終わりは、成功も失敗も同じ口(`notify`)で告げる。失敗だけ `OP_FAILED`(別の寿命)で
   * 出していたので、「画像にしています…」(進行中の欄)が画面下に居座り、失敗の字は 10 秒で消えた。
   */
  it('🔴 始めた後の失敗は「画像にしています…」の後に問題として告げる(OP_FAILED へ回さない)', async () => {
    for (const capture of [
      async (): Promise<NoteImageCapture | null> => {
        throw new Error('壊れた');
      },
      async (): Promise<NoteImageCapture | null> => null,
      async (): Promise<NoteImageCapture | null> => cap({ images: [] }),
    ]) {
      const h = harness({}, capture);
      expect(await exportNoteImage(h.deps, 'a', 'png')).toBe(false);
      expect(h.notes[0]).toBe('画像にしています…');
      expect(h.problems.length, '失敗を問題として告げていない').toBe(1);
      expect(h.notes.at(-1), '進行中の字のまま終わっている').toBe(h.problems[0]);
      expect(h.errors(), '始めた後の失敗が OP_FAILED へ回っている(進行中が居座る)').toEqual([]);
    }
    // 書き出しの途中の失敗(つなぐ処理が投げた)も同じ
    const j = harness({}, async () => cap({}, 2));
    (j.deps.join as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      throw new Error('つなげない');
    });
    expect(await exportNoteImage(j.deps, 'a', 'png')).toBe(false);
    expect(j.problems).toEqual(['画像にできませんでした: つなげない']);
    expect(j.errors()).toEqual([]);
  });

  it('🔴 長いノートは何枚目まで描けたかを進行中の欄に出す(1 枚なら出さない)', async () => {
    const h = harness({}, async () => cap());
    (h.deps.capture as ReturnType<typeof vi.fn>).mockImplementation(async (progress: (d: number, t: number) => void) => {
      progress(1, 3);
      progress(2, 3);
      progress(3, 3);
      return cap();
    });
    expect(await exportNoteImage(h.deps, 'a', 'png')).toBe(true);
    expect(h.notes.slice(0, 3)).toEqual(['画像にしています…', '画像にしています…(1 / 3 枚)', '画像にしています…(2 / 3 枚)']);
    expect(isProgressNotice(h.notes[1]!), '進行中の字の形ではない(結果として積まれる)').toBe(true);
    expect(noteImageProgressMessage(1, 1)).toBeNull();
  });
});
