/** @vitest-environment happy-dom */
/**
 * 🔴 **落とした `.vcf` / `.md` は、取り込むボタンで選んだときと同じ結果になる**(#535 ①)。
 *
 * ## 直す前は「別のことが起きて」いた
 *
 * スマホから出した `contacts.vcf` はダウンロードフォルダに在り、user は
 * **窓へドラッグして落とす**(いちばん自然な手)。ところが `routeFiles` は
 * 「画像でなければ添付」に倒していたので、**連絡先は 1 件も増えず、
 * `contacts.vcf` という添付が 1 つ増えて**いた。
 * 🔑 「取り込めなかった」ではなく「**別のことが起きた**」ので、
 * user は自分が何を間違えたのか分からない ── そして片づける物が 1 つ残る。
 *
 * ⚠ **添付したい人の道は残っている**(「添付」ボタンから選べば添付になる)。
 */
import { describe, expect, it } from 'vitest';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { bindActions, type BinderServices } from '../../src/adapter/ui/actions/binder';

/** file を持つ drop event を作る(happy-dom に `DragEvent` の実体は無い)。 */
function dropEvent(files: File[]): Event & { defaultPrevented: boolean } {
  const e = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', {
    value: {
      types: ['Files'],
      dropEffect: 'none',
      files: { length: files.length, item: (i: number) => files[i] ?? null },
      items: [],
    },
  });
  return e as Event & { defaultPrevented: boolean };
}

const file = (name: string, type = ''): File => new File(['x'], name, { type });

function setup(
  over: Partial<BinderServices> = {},
  phase: 'ready' | 'editing' | 'section-draft' = 'ready',
) {
  document.body.textContent = '';
  const root = document.createElement('div');
  root.innerHTML =
    '<div data-pkc-region="detail"><textarea data-pkc-field="row-source"></textarea></div>' +
    '<div data-pkc-region="filer-table"><input data-pkc-field="find" /></div>';
  document.body.append(root);
  const calls = { attach: [] as File[][], imported: [] as File[][] };
  const services: BinderServices = {
    attachFiles: (files) => calls.attach.push(files),
    importFiles: (files) => calls.imported.push(files),
    ...over,
  };
  const dispatcher = new Dispatcher();
  /**
   * ⚠ **起動まで進める**(`new Dispatcher()` は `initializing`)── 取込は
   *   `phase === 'ready'` でしか受けないので、ここを飛ばすと**全部が添付に落ちて**
   *   「取込へ倒す」を見たつもりの test が**何も見ない**(2026-08-29 に実際に踏んだ)。
   */
  dispatcher.dispatch({
    type: 'SYS_BOOTED',
    cid: 'c1',
    metas: [
      {
        lid: 'n1',
        title: 'メモ',
        archetype: 'text',
        created_at: null,
        updated_at: null,
        entry_order: 1,
        status: null,
        date: null,
        archived: 0,
      } as never,
    ],
    relations: [],
  });
  if (phase === 'editing') {
    // ⚠ **実物の経路で編集へ入れる**(state を手で捏ねない)
    dispatcher.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
    dispatcher.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: 'メモ\n' });
    dispatcher.dispatch({ type: 'START_EDIT' });
  }
  if (phase === 'section-draft') {
    /**
     * 🔴 **章の欄も実物の経路で開く**(#1044 段2 3巡目の修理、S3)。
     * ⚠ 章の欄は `phase` を `ready` のまま保つ(設計 doc §3)ので、
     *   `phase === 'ready'` のまま `sectionDraft` だけが立つ ── これが
     *   `routeFiles` の `phase === 'ready'` 判定だけでは素通りする当の窓である。
     */
    dispatcher.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
    dispatcher.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: '## 見出し\n\n中身\n' });
    dispatcher.dispatch({ type: 'OPEN_SECTION_DRAFT', lid: 'n1', line: 0 });
  }
  bindActions(root, dispatcher, services);
  return {
    root,
    dispatcher,
    calls,
    outside: root.querySelector('input')!,
    ta: root.querySelector<HTMLTextAreaElement>('[data-pkc-field="row-source"]')!,
  };
}

describe('落とした file の行き先(#535 ①)', () => {
  it('🔴 `.vcf` を落とすと、添付ではなく**取り込む**', () => {
    const { outside, calls } = setup();
    outside.dispatchEvent(dropEvent([file('contacts.vcf', 'text/vcard')]));
    expect(calls.imported, '取込へ行っていない').toHaveLength(1);
    expect(calls.imported[0]?.[0]?.name).toBe('contacts.vcf');
    // 🔑 **対照群** ── 添付には行っていない(直す前はこちらだけが動いていた)
    expect(calls.attach, 'まだ添付へ回している').toHaveLength(0);
  });

  it('🔴 `.ics` を落とすと、添付ではなく予定として**取り込む**(#855 段 D)', () => {
    const { outside, calls } = setup();
    outside.dispatchEvent(dropEvent([file('work.ics', 'text/calendar')]));
    expect(calls.imported, '取込へ行っていない').toHaveLength(1);
    expect(calls.imported[0]?.[0]?.name).toBe('work.ics');
    expect(calls.attach, 'まだ添付へ回している').toHaveLength(0);
  });

  it('🔴 `.md` も同じ(取込の振り分けが受ける 2 種は揃える)', () => {
    const { outside, calls } = setup();
    outside.dispatchEvent(dropEvent([file('note.md', 'text/markdown')]));
    expect(calls.imported).toHaveLength(1);
    expect(calls.attach).toHaveLength(0);
  });

  it('🔴 `.txt` も同じ(台帳 #1852 F1・依頼 171。「取り込む」で選べる物は、落としても取り込む)', () => {
    const { outside, calls } = setup();
    outside.dispatchEvent(dropEvent([file('メモ.txt', 'text/plain')]));
    expect(calls.imported, '取込へ行っていない').toHaveLength(1);
    expect(calls.imported[0]?.[0]?.name).toBe('メモ.txt');
    expect(calls.attach, 'まだ添付へ回している').toHaveLength(0);
  });

  it('🔴 `.txt` が画像と混ざっていたら、これまでどおり添付', () => {
    const { outside, calls } = setup();
    outside.dispatchEvent(dropEvent([file('メモ.txt'), file('photo.png', 'image/png')]));
    expect(calls.attach).toHaveLength(1);
    expect(calls.imported).toHaveLength(0);
  });

  it.each([
    'メモ.pkc3-full.zip',
    'メモ.pkc3-part.zip',
    'メモ.pkc3-notes.zip',
    '旧.pkc3.zip',
    '閲覧.pkc3.html',
    'MEMO.PKC3-FULL.ZIP',
  ])('🔴 バックアップ %s を落とすと、添付ではなく**取り込む**(#1632)', (name) => {
    const { outside, calls } = setup();
    outside.dispatchEvent(dropEvent([file(name, 'application/zip')]));
    expect(calls.imported, '取込へ行っていない').toHaveLength(1);
    expect(calls.imported[0]?.[0]?.name).toBe(name);
    expect(calls.attach, 'まだ添付へ回している').toHaveLength(0);
  });

  it.each(['スライド.pptx', 'SLIDE.PPTX', 'PKC3-20261223.md.zip', 'メモ.MD.ZIP'])(
    '🔴 %s を落とすと、「取り込む」で選んだときと同じく**取り込む**(#2244 / Q-009、user 裁定 2026-12-23)',
    (name) => {
      const { outside, calls } = setup();
      outside.dispatchEvent(dropEvent([file(name, 'application/zip')]));
      expect(calls.imported, '取込へ行っていない').toHaveLength(1);
      expect(calls.imported[0]?.[0]?.name).toBe(name);
      expect(calls.attach, 'まだ添付へ回している').toHaveLength(0);
    },
  );

  it('🔴 対照群: .pptx・.md.zip でも画像と混ざっていたら、これまでどおり添付(#2244)', () => {
    for (const name of ['スライド.pptx', 'x.md.zip']) {
      const { outside, calls } = setup();
      outside.dispatchEvent(dropEvent([file(name), file('photo.png', 'image/png')]));
      expect(calls.attach, name).toHaveLength(1);
      expect(calls.imported, name).toHaveLength(0);
    }
  });

  it('🔴 対照群: 名前が .md.zip でない zip(md.zip だけ・.md.zip.bak など)は、これまでどおり添付(#2244)', () => {
    for (const name of ['md.zip', 'x.md.zip.bak', 'x.mdzip', 'x.md-zip']) {
      const { outside, calls } = setup();
      outside.dispatchEvent(dropEvent([file(name, 'application/zip')]));
      expect(calls.attach, name).toHaveLength(1);
      expect(calls.imported, name).toHaveLength(0);
    }
  });

  it('🔴 対照群: ふつうの zip / HTML は、これまでどおり**添付**(添付したい人の動きを変えない)', () => {
    for (const name of ['写真.zip', 'page.html', 'x.pkc3.zip.bak', 'notpkc3.zip']) {
      const { outside, calls } = setup();
      outside.dispatchEvent(dropEvent([file(name, 'application/zip')]));
      expect(calls.attach, name).toHaveLength(1);
      expect(calls.imported, name).toHaveLength(0);
    }
  });

  it('🔴 バックアップが画像と混ざっていたら、これまでどおり添付', () => {
    const { outside, calls } = setup();
    outside.dispatchEvent(dropEvent([file('a.pkc3-full.zip'), file('photo.png', 'image/png')]));
    expect(calls.attach).toHaveLength(1);
    expect(calls.imported).toHaveLength(0);
  });

  it('🔴 編集中にバックアップを落としても取込へ倒さない(動線を奪わない)', () => {
    const { outside, calls } = setup({}, 'editing');
    outside.dispatchEvent(dropEvent([file('a.pkc3-full.zip')]));
    expect(calls.imported).toHaveLength(0);
    expect(calls.attach).toHaveLength(1);
  });

  it('🔴 それ以外は、これまでどおり**添付**(挙動を広げすぎない)', () => {
    const { outside, calls } = setup();
    outside.dispatchEvent(dropEvent([file('scan.pdf', 'application/pdf')]));
    expect(calls.attach, '添付へ行っていない').toHaveLength(1);
    expect(calls.imported, '関係ない file を取込へ回している').toHaveLength(0);
  });

  it('🔴 混ざっていたら添付のまま ── ⚠ 倒すと「落としただけで断り文」になる', () => {
    // `importFiles` は種類の違う file を**断る**ので、ここで倒すと
    // user は落としただけで「分けて取り込んでください」を読まされる
    const { outside, calls } = setup();
    outside.dispatchEvent(dropEvent([file('contacts.vcf'), file('photo.png', 'image/png')]));
    expect(calls.attach, '混在なのに取込へ回した').toHaveLength(1);
    expect(calls.imported).toHaveLength(0);
  });

  it('⚠ 受け手がいなければ、これまでどおり添付へ落ちる(黙って消さない)', () => {
    const { outside, calls } = setup({ importFiles: undefined });
    outside.dispatchEvent(dropEvent([file('contacts.vcf')]));
    expect(calls.attach, '受け手が無いときに何も起きていない').toHaveLength(1);
  });

  it('🔴 編集中は倒さない ── これまでどおり**添付**(動線を奪わない)', () => {
    /**
     * 🔴 **着地前に自分の diff を読み直して見つけた回帰**(2026-08-29)。
     * ⚠ 取込は `phase !== 'ready'` を**断る**ので、編集中に倒すと
     *   「編集を保存するか、編集をやめてから取り込んでください」を読まされる ──
     *   **これまでは添付できていた**ので、動線を 1 つ奪うことになる。
     */
    const { outside, calls, dispatcher } = setup({}, 'editing');
    expect(dispatcher.getState().phase, '前提: 編集に入っていない').toBe('editing');

    outside.dispatchEvent(dropEvent([file('contacts.vcf')]));
    expect(calls.attach, '編集中なのに添付へ落ちていない').toHaveLength(1);
    expect(calls.imported, '編集中に取込へ倒した(断り文になる)').toHaveLength(0);
  });

  /**
   * 🔴 **章の欄が開いている間も倒さない**(#1044 段2 3巡目の修理、S3)。
   *
   * ⚠ 章の欄は `phase` を `ready` のまま保つ(設計 doc §3)ので、上の
   *   「編集中は倒さない」の判定(`phase === 'ready'`)だけでは素通りする ──
   *   直す前は章の欄を開いたまま `.vcf` / `.md` を落とすと**取込へ倒れ**、
   *   `importMarkdownFiles` / `importVcfFiles` の phase 検査(`phase !== 'ready'`)
   *   も素通りして**新しい entry を作っていた**(章の欄が指すノートとは無関係の
   *   取込が、user が触っている画面の裏で走る)。
   * 🔑 `hasUnsavedTyping`(`phase === 'editing' || sectionDraft !== null`)に
   *   揃えたので、編集中と同じく**添付へ倒れる**。
   */
  it('🔴 章の欄が開いている間も倒さない ── これまでどおり**添付**(#1044 段2 3巡目の修理、S3)', () => {
    const { outside, calls, dispatcher } = setup({}, 'section-draft');
    expect(dispatcher.getState().phase, '前提が崩れている(phase が ready でない)').toBe('ready');
    expect(dispatcher.getState().sectionDraft, '前提が崩れている(開けていない)').not.toBeNull();

    outside.dispatchEvent(dropEvent([file('contacts.vcf')]));
    expect(calls.attach, '章の欄が開いているのに添付へ落ちていない').toHaveLength(1);
    expect(calls.imported, '章の欄が開いているのに取込へ倒した(無関係な entry を作る)').toHaveLength(
      0,
    );
  });

  it('🔴 章の欄が開いている間の `.md` も同じ(取込の振り分けが受ける 2 種は揃える)', () => {
    const { outside, calls } = setup({}, 'section-draft');
    outside.dispatchEvent(dropEvent([file('note.md', 'text/markdown')]));
    expect(calls.attach).toHaveLength(1);
    expect(calls.imported).toHaveLength(0);
  });

  it('🔴 本文の欄へ落としても取り込む(面で結果を変えない)', () => {
    // ⚠ 画像は本文へ差し込まれるが、`.vcf` は**どこへ落としても取込**である
    //    ── 落とす場所で結果が変わると、user は「どこへ落とすか」を覚える羽目になる
    const { ta, calls } = setup();
    ta.dispatchEvent(dropEvent([file('contacts.vcf')]));
    expect(calls.imported).toHaveLength(1);
    expect(calls.attach).toHaveLength(0);
  });
});

describe('フォルダを落としたとき(台帳 #1852 束 F1、依頼 172)', () => {
  /** フォルダ入りの drop(`items` に `webkitGetAsEntry` を持つ)。 */
  function dirDrop(dirs: string[], files: File[] = []): Event {
    const e = new Event('drop', { bubbles: true, cancelable: true });
    const items = [
      ...dirs.map((name) => ({
        kind: 'file',
        webkitGetAsEntry: () => ({ isDirectory: true, name }),
        getAsFile: () => new File([''], name),
      })),
      ...files.map((f) => ({
        kind: 'file',
        webkitGetAsEntry: () => ({ isDirectory: false, name: f.name }),
        getAsFile: () => f,
      })),
    ];
    const all = [...dirs.map((n) => new File([''], n)), ...files];
    Object.defineProperty(e, 'dataTransfer', {
      value: {
        types: ['Files'],
        dropEffect: 'none',
        files: { length: all.length, item: (i: number) => all[i] ?? null },
        items,
      },
    });
    return e;
  }

  it('🔴 フォルダだけ落とすと、取り込みにも添付にも流さず、日本語で断る', () => {
    const { outside, calls, dispatcher } = setup();
    const ev = dirDrop(['資料']);
    outside.dispatchEvent(ev);
    expect(calls.imported).toHaveLength(0);
    expect(calls.attach, '空の添付が出来る').toHaveLength(0);
    expect(ev.defaultPrevented, '止めないとブラウザがページごと遷移する').toBe(true);
    const err = dispatcher.getState().error ?? '';
    expect(err).toContain('「資料」');
    expect(err).toContain('フォルダのままでは取り込めません');
    expect(err).toContain('中のファイルを選んでください');
  });

  it('🔴 ファイルと混ざっていたら、残りも取り込まず、そう言う(部分成功を成功の顔で返さない)', () => {
    const { outside, calls, dispatcher } = setup();
    outside.dispatchEvent(dirDrop(['資料'], [file('a.md')]));
    expect(calls.imported).toHaveLength(0);
    expect(dispatcher.getState().error ?? '').toContain('ほかのファイルも取り込んでいません');
  });

  it('対照群: フォルダの無い drop は、これまでどおり取り込みへ行く(断りが全部の drop に出ていない)', () => {
    const { outside, calls, dispatcher } = setup();
    outside.dispatchEvent(dirDrop([], [file('a.md')]));
    expect(calls.imported).toHaveLength(1);
    expect(dispatcher.getState().error ?? '').not.toContain('フォルダ');
  });
});
