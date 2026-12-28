/**
 * 🔴 **版の印(#2378 / 外部レビュー Q-064・Q-067)── ノートの版を「同じか違うか」で見分ける小さな名前**。
 *
 * 版は今まで題名・種類・本文・置き場所の指紋だけで見ていた。指紋は中身が同じなら同じ ── だから
 * - 相手が**前の字へ戻した**版を「相手は変えていない」と読み、こちらの続きで黙って上書きした(Q-064)。
 * - 3 台で、2 台が順に**書き継いだだけ**なのに、3 台目が「両方が変えた」と読んで競合のコピーを作った(Q-067)。
 *
 * 印は、端末が**自分のファイルを書き出す時**に、前に書き出した版と違うノートにだけ新しく振る(`<端末 id>.<連番>`)。
 * 相手の版を受け取ったら、その版の印を引き継ぐ(同じ版は、どの端末でも同じ印)。
 *
 * ## 見る所(`sync-plan.ts` の `markedBaseline`)
 * 1. **相手の前回の版の記録**(同期の記録の印): 字は前回と同じなのに印が違う = 相手はその後に変えた(戻した)。
 * 2. **よその端末どうしの「見た」**(相手のファイルの `peerBases` の印): 相手がこちらの今の版を見た上での版 = こちらの版の続き。
 * 3. **こちらが読んだ印**(`seen`): 相手の今の版を、こちらは前に受け取って(合わせて)いる = 相手の版はこちらの版の前。
 *
 * ⚠ 印の無いファイル(古い版の PKC3・AI の書く差分)は今までどおり指紋だけで読む(印は読み飛ばせる欄)。
 * ⚠ pure module。
 */
import { fpEqual, type Fp } from './change-set';

/** 1 つのノートで憶える、読んだ印の数(新しい方から)。 */
export const MARK_SEEN_MAX = 16;
/** 印の長さの上限(読むとき。長すぎる物は無かった物として扱う)。 */
export const MARK_MAX_LENGTH = 64;

export interface MarkRow {
  /** こちらの今の版の印(`fp` がこちらの今の指紋と同じ時だけ有効)。 */
  readonly own?: { readonly fp: Fp; readonly v: string };
  /** こちらが受け取って合わせた版の印(新しい物が後ろ)。 */
  readonly seen: readonly string[];
}

export function isMark(v: unknown): v is string {
  return typeof v === 'string' && v !== '' && v.length <= MARK_MAX_LENGTH;
}

export function markOf(device: string, seq: number): string {
  return `${device}.${seq}`;
}

export function encodeMarkRow(r: MarkRow): string {
  const o: { f?: { c: string; p?: string }; v?: string; s?: string[] } = {};
  if (r.own !== undefined) {
    o.f = r.own.fp.place === undefined ? { c: r.own.fp.content } : { c: r.own.fp.content, p: r.own.fp.place };
    o.v = r.own.v;
  }
  if (r.seen.length > 0) o.s = [...r.seen];
  return JSON.stringify(o);
}

/** 行の読み込み。形が違う欄は無かった物として扱う。 */
export function decodeMarkRow(v: string | null | undefined): MarkRow {
  if (typeof v !== 'string') return { seen: [] };
  try {
    const o = JSON.parse(v) as { f?: { c?: unknown; p?: unknown }; v?: unknown; s?: unknown };
    if (typeof o !== 'object' || o === null) return { seen: [] };
    const seen = Array.isArray(o.s) ? o.s.filter(isMark).slice(-MARK_SEEN_MAX) : [];
    const f = o.f;
    if (isMark(o.v) && typeof f === 'object' && f !== null && typeof f.c === 'string' && f.c !== '' && (f.p === undefined || typeof f.p === 'string')) {
      const fp: Fp = f.p === undefined ? { content: f.c } : { content: f.c, place: f.p as string };
      return { own: { fp, v: o.v }, seen };
    }
    return { seen };
  } catch {
    return { seen: [] };
  }
}

/**
 * 読んだ印を足す(新しい方から `MARK_SEEN_MAX` 件)。⚠ 既に在る物は動かさない(同期のたびに行を書き直さない)。
 * 戻り = 変わらなければ `null`。
 */
export function addSeen(seen: readonly string[], add: Iterable<string>): string[] | null {
  const out = [...seen];
  let changed = false;
  for (const m of add) {
    if (!isMark(m) || out.includes(m)) continue;
    out.push(m);
    changed = true;
  }
  return changed ? out.slice(-MARK_SEEN_MAX) : null;
}

/** こちらの今の版の印(行の版が今の指紋と同じ時だけ)。 */
export function ownMarkOf(row: MarkRow | undefined, fp: Fp): string | undefined {
  return row?.own !== undefined && fpEqual(row.own.fp, fp) ? row.own.v : undefined;
}

/** 取り込みで変える印の行(1 ノート分)。`own: null` = 今の版の印を外す(次の書き出しで新しく振る)。 */
export interface MarkUpdate {
  key: string;
  own?: { fp: Fp; v: string } | null;
  seen?: string[];
}
