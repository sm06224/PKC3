/**
 * P7 段②: **素の `.md` を 1 件受け取って entry にする**(設計 doc §1)。
 *
 * 🔑 **md ZIP(段④ の書出し)の逆ではない**。あちらは「フォルダごと」、
 * これは「1 ファイル」── 混ぜると「どっちの経路で壊れたか」が分からなくなる
 * (裁定 §5-4)。フォルダ取込(`assets/` の解決込み)は別の段。
 *
 * ⚠ **本文は原文のまま**。frontmatter を parse し直して再構築しない ── P6d 段④ で
 * 踏んだ規律(`parseFrontmatter` + `serializeFrontmatter` の往復は入れ子 mapping /
 * block scalar / コメントを落とし、16KB 級の frontmatter では body を消し飛ばした)。
 * ここで parse するのは **題名と archetype を読むためだけ**で、書き戻さない。
 */
import { parseFrontmatter } from '@features/markdown/frontmatter';
import { scanLinks } from '@features/markdown/link-scan';
import { importTitleOf } from './fold-breaks';

/** `file_handlers` が宣言する拡張子。⚠ manifest と parity test で縛る。 */
export const MARKDOWN_EXTENSIONS = ['.md', '.markdown'] as const;

/**
 * frontmatter の `archetype` として受ける値。
 *
 * 🔴 **「フレーバーが登録されているか」で判定してはいけない**(review M-2)。
 * `getFlavor` は登録の無い archetype を text にフォールバックするので、その式は
 * `folder` / `generic` / `opaque` ── **一級の archetype なのに専用フレーバーを
 * 持たないもの** ── を「未知」として拒む。⚠ 自分の md ZIP export は全 entry に
 * `archetype: <値>` を書くので、**自分で書き出した md を取り込み直すと
 * フォルダがノートに化け、しかも事実に反する「未知」注意が出て**いた。
 *
 * ⚠ `attachment` は入れない ── 単一 md は bytes を持ってこられないので、
 * 受けると**中身の無い添付 entry**ができる(開けないのに壊れて見えない)。
 */
const ACCEPTED_ARCHETYPES: ReadonlySet<string> = new Set([
  'text',
  'todo',
  'textlog',
  'form',
  'spreadsheet',
  // 🔴 **雛形も受ける**(#196 / B-2、2026-08-25)。⚠ 受けないと、書き出した雛形を
  //    取り込み直したとき**普通のノートに化ける** ── 「取り込みが何も足さずに通る」は
  //    archetype に置いた理由そのものなので、ここを落とすとその理由が嘘になる。
  //    ⚠ 単一 md で完結する(bytes を持たない)ので `attachment` の理由は当たらない。
  'snippet',
  // 🔴 **スタックも受ける**(#633 段③)── 受けないと、書き出した入れ物を取り込み直したとき
  //    普通のノートに化ける(雛形と同じ理由。本文はリンクの箇条書きで単一 md に収まる)
  'stack',
  // 🔴 **スマートフォルダも受ける**(#870、2026-09-13)── 雛形・スタックと**同じ理由**で
  //    入れるべきだったのに、**入れ忘れていた**(この 2 つの理由がすぐ上に書いてあるのに)。
  //    ⚠ 条件は frontmatter の平らな key なので、単一 md に収まる(`smart-spec.ts`)。
  //    受けないと、書き出したスマートフォルダを取り込み直したとき**普通のノートに化け**、
  //    **条件で集める働きだけが静かに消える**(本文は残るので壊れて見えない)
  'smart',
  // 🔴 **グループ用のノートも受ける**(#857 段②)── 受けないと、書き出した
  //    グループを取り込み直したとき普通のノートに化け、**見出しの目印だけが消える**
  //    (本文は残るので壊れて見えない)。中身は frontmatter 1 行で単一 md に収まる
  'appgroup',
  'folder',
  'generic',
  'opaque',
]);

export interface PlainMarkdownEntry {
  title: string;
  archetype: string;
  /** **原文のまま**(frontmatter を含む)。 */
  body: string;
  /** 解決しない相対パス参照(`![](images/a.png)` など)の重複除去済み一覧。 */
  unresolvedRefs: string[];
  /** 可視化する注意。空 = 何も言うことがない。 */
  warnings: string[];
}

/**
 * 🔴 **取り込む file の更新日時を、ノートの更新日の刻み(`YYYY-MM-DD HH:MM:SS`、UTC)にする**(台帳 #1852 の束 B1、依頼 176)。
 *
 * user の物語: 3 年前に書いた `.md` を取り込むと、更新日が「いま」になり、更新日順の一覧の先頭に並んでしまう。
 * ⚠ 読めない時刻(0 以下 / 数でない)と**未来の時刻**は `null` ── 「いま」に倒す(捏造しない・順序を壊さない)。
 * ⚠ 形は `pkc2-convert.ts` の `toStoredStamp` と同じ(画面の日付が `Z` 無しを UTC と読む規則に乗る)。
 */
export function stampOfFileTime(lastModifiedMs: number, nowMs: number): string | null {
  if (!Number.isFinite(lastModifiedMs) || lastModifiedMs <= 0 || lastModifiedMs > nowMs) return null;
  return new Date(lastModifiedMs).toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * 🔴 **前書きの `created_at` / `updated_at` を、ノートの日付の刻みにする**(#2226 / Q-002)。
 *
 * PKC3 の Markdown の書き出しは前書きに日付を書く(DB の形 `YYYY-MM-DD HH:MM:SS`、UTC)のに、zip の取り込みは
 * 読まなかった ── 取り込み直すと全部が「いま」になり、更新日順の一覧の先頭に並んだ。
 * - DB の形(`Z` も `T` も無い)は **UTC として**読む(`Date.parse` に渡すと手元の時刻として読まれてずれる)。
 * - それ以外(ISO 8601 など)は `Date.parse` に任せる。
 * ⚠ 読めない・未来の値は `null`(「いま」に倒す。`stampOfFileTime` と同じ門)。
 */
export function stampOfMeta(v: unknown, nowMs: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (t === '') return null;
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(t);
  return stampOfFileTime(m ? Date.parse(`${m[1]!}T${m[2]!}Z`) : Date.parse(t), nowMs);
}

/** 拡張子で md か判定する。⚠ 中身では判定しない ── **どんなテキストも md として妥当**。 */
export function isMarkdownFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return MARKDOWN_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/**
 * 🔴 **「取り込む」で選べるテキストファイル(`.txt`)**(台帳 #1852 の束 F1、依頼 171。Gemini 裁定 = 取り込めるようにする)。
 *
 * ⚠ `MARKDOWN_EXTENSIONS` には入れない ── あちらは `manifest.webmanifest` の `file_handlers` と parity test で縛られ、
 *   窓へ落としたときの振り分け(`.txt` は添付のまま)も同じ判定を見ている。`.txt` は**選んで取り込む**ときだけ md と同じ道に乗せる。
 * ⚠ 本文は原文のまま(md と同じ。どんなテキストも md として妥当)。
 */
export function isPlainTextFileName(fileName: string): boolean {
  return fileName.toLowerCase().endsWith('.txt');
}

/** ファイル名 → 題名候補(ディレクトリと拡張子を落とす)。 */
export function titleFromFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? '';
  const lower = base.toLowerCase();
  const ext = [...MARKDOWN_EXTENSIONS, '.txt'].find((e) => lower.endsWith(e));
  return (ext ? base.slice(0, -ext.length) : base).trim();
}

/**
 * 本文の先頭 ATX 見出し(`# 見出し`)を拾う。
 *
 * ⚠ **fence の中は見出しではない**。``` で囲まれた `# comment` を題名にすると、
 * shell script を貼った md が全部「# !/bin/bash」になる。
 * ⚠ setext(`題名\n===`)は拾わない ── 拾う判定を増やすほど「どれで決まったか」が
 * 説明できなくなる。宣言した規則(doc §1)は ATX だけである。
 */
export function firstHeading(body: string): string | null {
  let fence: { char: string; len: number } | null = null;
  // 🔴 **`split('\n')` で全行を作らない**。見出しは普通いちばん上にあるのに、
  // 3MB の md では**全部を配列にしてから 1 行目を見て**いた(実測 214ms)。
  // 行境界を都度探して、見つけた時点で抜ける ── 同 0.01ms。
  // 🔴 **行末は `\n` だけではない**。CommonMark の line ending は `\n` / `\r` /
  // `\r\n` の 3 つで、markdown-it も `\r\n?` を `\n` に正規化してから parse する。
  // `split('\n')` は `\r` を行末に残し、`.` は `\r` にマッチせず `$` は文字列末尾
  // のみなので `# 見出し\r` は**どうやってもマッチしない** ── CRLF の md
  // (Windows / autocrlf)では題名の 2 段目が丸ごと死んでいた(review H-1)。
  // ⚠ frontmatter 付きの入力では `parseFrontmatter` が CRLF を正規化して
  // **救ってしまう**ので、pin するときは frontmatter 無しで見ること
  const EOL = /\r\n|[\r\n]/g;
  for (let start = 0; start <= body.length; ) {
    EOL.lastIndex = start;
    const eol = EOL.exec(body);
    const line = body.slice(start, eol ? eol.index : body.length);
    start = eol ? eol.index + eol[0].length : body.length + 1;
    const fenceMark = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMark) {
      const mark = fenceMark[1]!;
      // ⚠ **閉じは開き以上の長さ**(CommonMark)── 1 文字比較だと
      // 「4 個で開いて 3 個で閉じる」= markdown を説明する文書が壊れ、
      // コードブロックの中の見出しが題名になる(review M-1 で実証)
      if (fence === null) fence = { char: mark[0]!, len: mark.length };
      else if (mark[0] === fence.char && mark.length >= fence.len) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const atx = /^ {0,3}#{1,6}(?:\s+(.*))?$/.exec(line);
    if (atx) {
      // 閉じ `#` を落とす(`# 題名 ###`)。`#` だけの行は題名なしとして次を見ない
      const text = (atx[1] ?? '').replace(/\s+#+\s*$/, '').trim();
      return text === '' ? null : text;
    }
  }
  return null;
}

/**
 * 🔴 **見出しから付ける題名は、記号を外した「見える字」にする**(台帳 #1852 束 R1、依頼 262 A)。
 *
 * 前書きに題名が無い md は最初の見出しが題名になる。見出しの原文のままだと
 * `# **太字** と [リンク](http://x)` の題名に記号が残り、一覧で探しにくい。
 * 外すのは題名にするときだけ ── **本文は 1 字も変わらない**。
 *   `**` `__` `*` `_` `~~` `==` と `` ` `` は外す / リンクは見える字だけ / 画像は代替の字 /
 *   `[[Wiki Link]]` は中の字(`[[先|見える字]]` は見える字)/ 行末の `{#…}` `{.…}` は消す /
 *   `\*` のような逃がしは元の字に戻す。
 * ⚠ 全部外れて空になったら `null`(次の候補 = ファイル名へ)。
 */
export function headingToTitle(raw: string): string | null {
  const kept: string[] = [];
  let s = raw.replace(/\\([!-/:-@[-`{-~])/g, (_m, ch: string) => {
    kept.push(ch);
    return `\uE000${kept.length - 1}\uE001`;
  });
  // 行末の属性 `{#id}` / `{.class}`
  s = s.replace(/[ \t]*\{[#.][^{}]*\}[ \t]*$/, '');
  // 画像・リンク(参照形式も)・Wiki リンク・ルビ
  s = s.replace(/!\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, '$1');
  s = s.replace(/\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');
  s = s.replace(/\[\[ruby:([^|\]]*)\|[^\]]*\]\]/g, '$1');
  s = s.replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1');
  // コード(中の記号は強調ではない ── 先に退避する)
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _q: string, inner: string) => {
    kept.push(inner);
    return `\uE000${kept.length - 1}\uE001`;
  });
  // 強調・取り消し線・ハイライト
  s = s.replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2');
  s = s.replace(/(?<![\p{L}\p{N}_*])([*_])(?=[^\s*_])([^*_]+?)(?<=\S)\1(?![\p{L}\p{N}_*])/gu, '$2');
  s = s.replace(/(~~|==)(?=\S)(.+?)(?<=\S)\1/g, '$2');
  s = s.replace(/\uE000(\d+)\uE001/g, (_m, i: string) => kept[Number(i)] ?? '');
  s = s.trim();
  return s === '' ? null : s;
}

/**
 * 相対パス参照(解決しない)を数える。⚠ 数えるだけで、本文は書き換えない。
 *
 * 🔴 走査は **`markdown/link-scan.ts` の 1 本**に寄せてある(review M-3)。
 * 自前で `](…)` だけを見ていたときは、**参照形式リンクと HTML の `src`** ──
 * つまり「黙って画像が壊れる」いちばん数えたい形 ── を取りこぼし、逆に
 * fence / 行内コード / エスケープの中まで数えて**嘘の警告**を出していた
 * (誤差が両方向に出ていた)。
 */
function scanUnresolvedRefs(text: string): string[] {
  const found = new Set<string>();
  for (const site of scanLinks(text).sites) {
    const dest = site.dest.trim();
    if (dest === '') continue;
    // 外部 URL / 内部 anchor / 既に解決済みの添付参照は「未解決」ではない
    // 🔴 `file:` と Windows のドライブ(`C:\x` / `C:/x`)は外部 URL ではない ── 手元の PC の path なので、持ってこられない参照として数える。
    //    ⚠ scheme は 2 字以上(1 字は drive 文字)
    const local = /^file:/i.test(dest) || /^[a-zA-Z]:[\\/]/.test(dest);
    if (
      !local &&
      (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(dest) || dest.startsWith('#') || dest.startsWith('//'))
    ) {
      continue;
    }
    found.add(dest);
  }
  return [...found];
}

/**
 * Obsidian 形式のリンク(`[[Note]]` / `[[Note#h|alias]]` / `![[pic.png]]`)を数える。⚠ 数えるだけ(解決しない・書き換えない)。
 *
 * ⚠ PKC 自身の `[[ruby:…]]` `[[em:…]]` など `[[語:` で始まる記法は別物なので数えない。
 * ⚠ コードフェンスと行内コードの中は記法ではない(`scanLinks` と同じ向き)。
 */
export function countObsidianLinks(text: string): number {
  let n = 0;
  let fence: { char: string; len: number } | null = null;
  for (const line of text.split(/\r\n|[\r\n]/)) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (mark) {
      const m = mark[1]!;
      if (fence === null) fence = { char: m[0]!, len: m.length };
      else if (m[0] === fence.char && m.length >= fence.len) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const plain = line.replace(/(`+)[\s\S]*?\1/g, '');
    for (const m of plain.matchAll(/\[\[([^[\]\n]+)\]\]/g)) {
      if (/^[A-Za-z][A-Za-z0-9_-]*:/.test(m[1]!)) continue;
      n += 1;
    }
  }
  return n;
}

/**
 * 素の markdown 1 件を entry の材料にする。**純関数**(I/O も採番もしない)。
 *
 * @param text ファイルの中身(原文)
 * @param fileName 題名の最終候補。拡張子とディレクトリは落とす
 */
export function readPlainMarkdown(text: string, fileName: string): PlainMarkdownEntry {
  const warnings: string[] = [];
  const parsed = parseFrontmatter(text);
  // ⚠ cap 超過などで parse を諦めたときは `meta: {}` で返る ── **黙らせない**。
  // 題名や archetype が frontmatter にあるのに使われなかった、が静かに起きる
  for (const w of parsed.warnings) warnings.push(`前書き: ${w.detail}`);

  const metaTitle = parsed.meta['title'];
  // 🔴 見出しから付ける題名は記号を外した見える字(依頼 262)。外して空なら見出しは使わない(ファイル名へ)
  const headingRaw = firstHeading(parsed.body);
  const heading = headingRaw === null ? null : headingToTitle(headingRaw);
  const fromName = titleFromFileName(fileName);
  // 🔴 数・真偽の `title: 2024` / `title: true` も題名にする(#1087)。⚠ block scalar の印(`|` `>-` など)は
  //    `parseFlatYaml` が字のまま返す ── 中身ではないので題名にしない(見出し → file 名へ)
  const metaTitleText =
    typeof metaTitle === 'number' || typeof metaTitle === 'boolean'
      ? String(metaTitle)
      : typeof metaTitle === 'string' && !/^[|>][+-]?\d?$/.test(metaTitle.trim())
        ? metaTitle.trim()
        : '';
  const rawTitle =
    (metaTitleText !== '' ? metaTitleText : null) ??
    heading ??
    (fromName !== '' ? fromName : null) ??
    '無題';
  // 🔴 前書きの `title: "a\nb"` は `\n` が本当の改行になる ── 畳まないと題名が 2 行になり、外の字で新しい記法の行を差し込める(#1087)。上限も同じ口(200 字)
  const title = importTitleOf(rawTitle);

  // archetype は**登録済みのものだけ**受ける。未知の値をそのまま入れると
  // 「flavor が text fallback で動くのに、entry には嘘の archetype が残る」
  const metaArchetype = parsed.meta['archetype'];
  let archetype = 'text';
  if (typeof metaArchetype === 'string' && metaArchetype !== '') {
    if (ACCEPTED_ARCHETYPES.has(metaArchetype)) archetype = metaArchetype;
    else warnings.push(`前書きのノートの種類「${metaArchetype}」は取り込めないので、ふつうのノートにしました`);
  }

  // ⚠ 走査は **原文**に対して行う ── frontmatter の値に書かれた `![](x.png)` は
  // 本文の参照ではないが、`parsed.body` は cap 超過時に原文まるごとになる
  // (諦めると `body === text`)ので、どちらを渡しても frontmatter を完全には
  // 除けない。原文に統一して「多めに数える」側へ倒す ── 誤差の向きは
  // **false-keep**(言い過ぎ)側であって、黙って落とす側ではない
  const unresolvedRefs = scanUnresolvedRefs(text);
  if (unresolvedRefs.length > 0) {
    // 🔑 **件数で言う**(doc §1)。単一 md は添付を持ってこないので、参照は原文の
    // まま残る ── 黙って残すと「画像が出ない」だけが user に見える
    warnings.push(
      `画像・ファイルへの参照 ${unresolvedRefs.length} 件は解決していません(単一 md は添付を含みません): ${unresolvedRefs.slice(0, 5).join(', ')}${unresolvedRefs.length > 5 ? ' …' : ''}`,
    );
  }

  // 🔴 Obsidian のリンクは解決しない(字のまま残る)── 黙らない。件数だけ言う
  const obsidian = countObsidianLinks(text);
  if (obsidian > 0) {
    warnings.push(
      `Obsidian 形式のリンク(「[[…]]」「![[…]]」)${obsidian} 件は解決していません(記号のまま残ります)`,
    );
  }

  // ⚠ body は **text そのもの**。`parsed.body` ではない(あれは frontmatter を
  // 落としたうえ CRLF まで正規化されている ── 原文のままにならない)
  return { title, archetype, body: text, unresolvedRefs, warnings };
}
