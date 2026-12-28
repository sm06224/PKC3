/**
 * 🔴 **端末間の同期(#2000)段 1 ── 端末 id・連番・墓標・前回の合意の置き場と純関数**。
 *
 * ## 裁定: スキーマを変えない(`DB_SCHEMA_VERSION` を上げない)
 *
 * 足りない物は 4 つ ── 端末 id / 端末ごとの連番 / 墓標(画面では「削除の記録」)/ 相手ごとの前回の合意(画面では「同期の記録」)。
 * どれも **`settings` 表の行**で持てる。理由:
 *
 * - 版を上げると旧ビルドが同じ DB を開けなくなる(`schema.ts` 冒頭の #286 の教訓)。足すだけの行なら旧ビルドは知らずに動く。
 * - 同期が OFF の間は**行を 1 本も書かない**(既定の端末のデータは今と同一)。
 * - 端末 id がバックアップや人に渡す HTML で別の端末へ複製されないこと(`.pkc3-*.zip` は設定の表を読まない /
 *   可搬 HTML の DB 画像は `withMessagesRemoved` が `__sync__` の行を除く)は test で固定する。
 *   ⚠ OPFS の DB ファイルそのものを複製した場合だけ id が重なる → 重複の見分け方は設計 doc §12.1。
 *
 * ## 置き場: 端末の物は `__sync__`、ワークスペースごとの物は `__sync__:<cid>`
 *
 * - `SYNC_SCOPE`(端末ごとに 1 組): 端末 id・連番。
 * - `syncScope(cid)`(ワークスペースごと。`tag-color:<cid>` などと同じ作法): 墓標・前回の合意・相手のワークスペースとの対応。
 *   ワークスペースを削除したときは `deleteContainerRows` がこの区画も消す。
 * - ⚠ cid は端末ごとに乱数で作る(`mintContainerId`)ので、**端末をまたいで cid は一致しない**(バックアップの `cid` は
 *   本文中のリンクを写す用途だけ)。対応づけの規則は設計 doc §12.1。
 *
 * ## 裁定: 時計(updated_at)ではなく「内容の指紋 + 端末 id + 端末ごとの連番」
 *
 * - 変更の有無・競合の判定は指紋の三者比較だけ(`change-set.ts`)。時計は見ない → 時計ずれ・巻き戻しで結果が変わらない。
 * - 連番は端末ごとに単調増加(時計が戻っても進む)。端末ごとの順序づけ(「連番 N より後」)に使い、
 *   相手の連番を見たら `max` に追い付く(`advanceSeq`)。⚠ **端末をまたいだ連番の大小は比べない**(別の端末の連番は無関係)。
 * - 時計(`deletedAt`)を使うのは**古い墓標の整理だけ**。判定には使わない。
 *
 * ## 墓標: ゴミ箱の版だけでは足りない
 *
 * 消すと履歴にゴミ箱の版が残るが、**ゴミ箱を空にするとその版も消える** ── 版だけを墓標にすると、
 * 空にした後に他の端末の古いコピーが「新しいノート」として復活する。だから消した事実は**別に**
 * 墓標として持ち、ゴミ箱を空にしても消さない(`pruneTombstones` は期限・件数でだけ消す)。
 * 書く側(削除の経路)は段 2 で、同期が ON のときだけ書く。
 * こちらの墓標は `decideMerge` の `localTombstones` として三者比較に入る(合意が無い物の基準になる)。
 *
 * ⚠ pure module。乱数・保存は呼び手が持つ。
 */
import type { Baseline, Fp, Tombstone } from './change-set';

/** `settings` 表の scope(端末ごとの物)。`__fts__` と同じ作法(アプリ自身の行)。 */
export const SYNC_SCOPE = '__sync__';

/** ワークスペースごとの `settings` の scope(墓標・前回の合意・対応)。 */
export function syncScope(cid: string): string {
  return `${SYNC_SCOPE}:${cid}`;
}
export const SYNC_KEY_DEVICE = 'device';
export const SYNC_KEY_SEQ = 'seq';
/** 墓標の行: `tomb:<key>`。値は `encodeTombstone`。 */
export const SYNC_KEY_TOMB_PREFIX = 'tomb:';
/** 前回の合意の行(`syncScope(cid)` の中): `base:<相手の端末 id>`。値は `encodeBaseline`。 */
export const SYNC_KEY_BASE_PREFIX = 'base:';
/** 相手のワークスペースとの対応の行(`syncScope(cid)` の中): `pair:<相手の端末 id>`、値 = 相手の cid。設計 doc §12.1。 */
export const SYNC_KEY_PAIR_PREFIX = 'pair:';

/**
 * 🔴 **選択同期(#2066 段 5-A)の設定の行**(`syncScope(cid)` の中。スキーマは変えない)。
 *
 * | キー | 値 | 未設定のとき |
 * |---|---|---|
 * | `scope:mode` | `'all'` / `'selective'` | `'all'`(段 4 までと同じ = 既存の端末と完全に同じ動き) |
 * | `scope:related` | `'off'` / `'1hop'` / `'recursive'` | `'1hop'` |
 * | `sel:<lid>` | `'1'` | (人が直接指定した同期の対象。1 件 1 行。主キーの範囲で読む) |
 *
 * ⚠ 同期が OFF の間は 1 行も書かない(書く op は worker が `requireSyncEnabled` で断る)。
 * ⚠ 既定値と同じ値を書くときは行を消す(既定のままの端末に行を残さない)。
 */
export const SYNC_KEY_SCOPE_MODE = 'scope:mode';
export const SYNC_KEY_SCOPE_RELATED = 'scope:related';
export const SYNC_KEY_SEL_PREFIX = 'sel:';
/** `sel:` の次の文字(`;`)── 主キー `(scope, k)` の範囲で `sel:` の行だけを読む上限。 */
export const SYNC_KEY_SEL_END = 'sel;';

export type SyncScopeMode = 'all' | 'selective';
export type SyncRelatedMode = 'off' | '1hop' | 'recursive';
export const SYNC_SCOPE_MODE_DEFAULT: SyncScopeMode = 'all';
export const SYNC_RELATED_DEFAULT: SyncRelatedMode = '1hop';

export function isSyncScopeMode(v: unknown): v is SyncScopeMode {
  return v === 'all' || v === 'selective';
}

export function isSyncRelatedMode(v: unknown): v is SyncRelatedMode {
  return v === 'off' || v === '1hop' || v === 'recursive';
}

/** 行の値 → モード。無い・読めない値は既定(`'all'`)。 */
export function parseScopeMode(v: string | null | undefined): SyncScopeMode {
  return isSyncScopeMode(v) ? v : SYNC_SCOPE_MODE_DEFAULT;
}

/** 行の値 → 関連の範囲。無い・読めない値は既定(`'1hop'`)。 */
export function parseRelatedMode(v: string | null | undefined): SyncRelatedMode {
  return isSyncRelatedMode(v) ? v : SYNC_RELATED_DEFAULT;
}

/** 墓標を残す上限(件数)と期間(日)。超えたら古い順に捨てる(ゴミ箱を空にしても残すが、無限には持たない)。 */
export const TOMBSTONE_MAX = 5000;
export const TOMBSTONE_KEEP_DAYS = 180;

const DEVICE_ID_RE = /^[0-9a-f]{16}$/;

/** 乱数 8 バイトから端末 id(16 桁の 16 進)。⚠ 乱数の取得は adapter(`crypto.getRandomValues`)。 */
export function deviceIdFromBytes(bytes: ArrayLike<number>): string {
  if (bytes.length !== 8) throw new Error('端末 id は 8 バイトから作る');
  let s = '';
  for (let i = 0; i < 8; i++) s += ((bytes[i] as number) & 0xff).toString(16).padStart(2, '0');
  return s;
}

export function isDeviceId(v: unknown): v is string {
  return typeof v === 'string' && DEVICE_ID_RE.test(v);
}

/** 相手の id が自分と同じ = DB の複製。自分の id を作り直す合図。 */
export function isSameDevice(own: string, peer: string): boolean {
  return own === peer;
}

/** 連番の読み込み。壊れた値・負数は 0 から。 */
export function parseSeq(v: string | null | undefined): number {
  if (!v || !/^\d{1,15}$/.test(v)) return 0;
  return Number(v);
}

/** 自分の変更で連番を 1 つ進める。 */
export function nextSeq(current: number): number {
  return current + 1;
}

/** 相手の連番を見たとき、自分の連番を追い付かせる(戻さない)。 */
export function advanceSeq(own: number, seen: number): number {
  return Math.max(own, seen);
}

function encodeFp(fp: Fp): { c: string; p?: string } {
  return fp.place === undefined ? { c: fp.content } : { c: fp.content, p: fp.place };
}

function decodeFp(v: unknown): Fp | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.c !== 'string' || !r.c) return null;
  if (r.p === undefined) return { content: r.c };
  // 空の place は正当な値(`seedBaseline` も空の place は捨てない)。行ごと捨てない。空にできないのは content だけ
  if (typeof r.p !== 'string') return null;
  return { content: r.c, place: r.p };
}

export function encodeTombstone(t: Tombstone): string {
  return JSON.stringify({ f: encodeFp(t.lastFp), d: t.device, s: t.seq, t: t.deletedAt ?? '' });
}

/** 墓標の行の読み込み。形が違えば `null`(その行は無かった物として扱う)。日時が読めなければ `deletedAt` は付かない(日時不明)。 */
export function decodeTombstone(key: string, v: string | null | undefined): Tombstone | null {
  if (!v) return null;
  try {
    const o = JSON.parse(v) as unknown;
    if (typeof o !== 'object' || o === null) return null;
    const r = o as Record<string, unknown>;
    const fp = decodeFp(r.f);
    if (!fp || !isDeviceId(r.d) || typeof r.s !== 'number' || !Number.isInteger(r.s) || r.s < 0) return null;
    const base = { key, lastFp: fp, device: r.d, seq: r.s };
    return typeof r.t === 'string' && !Number.isNaN(Date.parse(r.t)) ? { ...base, deletedAt: r.t } : base;
  } catch {
    return null;
  }
}

/**
 * 🔴 `marks` = 相手の版の印(#2378)。各キーの行に `v` として足す(古い版は読み飛ばし、書き直すと落ちる = 指紋と印が食い違わない)。
 */
export function encodeBaseline(b: Baseline, marks?: Readonly<Record<string, string>>): string {
  const o = Object.create(null) as Record<string, { c: string; p?: string; v?: string }>;
  for (const [k, fp] of Object.entries(b)) {
    const m = marks?.[k];
    o[k] = m === undefined ? encodeFp(fp) : { ...encodeFp(fp), v: m };
  }
  return JSON.stringify(o);
}

/** 前回の合意の行に添えた、相手の版の印(#2378)。無い・読めない物は載らない。 */
export function decodeBaselineMarks(v: string | null | undefined): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  if (!v) return out;
  try {
    const o = JSON.parse(v) as unknown;
    if (typeof o !== 'object' || o === null || Array.isArray(o)) return out;
    for (const [k, raw] of Object.entries(o as Record<string, unknown>)) {
      if (decodeFp(raw) === null) continue;
      const m = (raw as { v?: unknown }).v;
      if (typeof m === 'string' && m !== '' && m.length <= 64) out[k] = m;
    }
  } catch {
    // 読めない → 印は無い
  }
  return out;
}

/** 前回の合意の読み込み。壊れていれば空(= 一度も同期していない扱い。⚠ 消した事実は墓標が補う)。 */
export function decodeBaseline(v: string | null | undefined): Baseline {
  if (!v) return {};
  try {
    const o = JSON.parse(v) as unknown;
    if (typeof o !== 'object' || o === null || Array.isArray(o)) return {};
    const out = Object.create(null) as Record<string, Fp>;
    for (const [k, raw] of Object.entries(o as Record<string, unknown>)) {
      const fp = decodeFp(raw);
      if (fp) out[k] = fp;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * 墓標を足す(消したとき)。同じキーがあれば、**同じ端末の記録は連番の大きい方**を残す。
 * 別の端末の記録どうしは連番を比べない(端末ごとの連番は無関係)ので、**あとから足した方**を残す。
 * ⚠ 時計も使わない。現在あるキー(消したあと戻した)は呼び手が先に `dropRevived` で外す。
 */
export function addTombstone(existing: readonly Tombstone[], t: Tombstone): Tombstone[] {
  const rest = existing.filter((e) => e.key !== t.key);
  const prev = existing.find((e) => e.key === t.key);
  rest.push(prev && prev.device === t.device && prev.seq > t.seq ? prev : t);
  return rest;
}

/**
 * 🔴 **戻した記録(#2363 / Q-071)**: 「この削除(消した端末と連番の名前)は取り消した」という記録。
 *
 * 削除の記録はほかの端末にも残っていて、ゴミ箱から戻したノートを次の同期でまた消してしまう(戻した端末にはもう記録が無い)。
 * そこで、戻した端末は**取り消した削除の名前**を同期のファイルで配り、受け取った端末はその名前の削除の記録を判定に入れない。
 * - 削除を受け取った端末は、自分の名前でなく**元の削除の名前**を引き継いで記録する(1 つの削除に名前は 1 つ)。
 * - 戻した後にまた消すと新しい名前になるので、取り消しは効かない(消すことは消せる)。
 * - ⚠ 名前だけで突き合わせる(時計・指紋は使わない)。古い版の端末は自分の名前で記録するので、その端末の分は取り消せない。
 */
export interface Revival {
  readonly key: string;
  readonly device: string;
  readonly seq: number;
}
/** 戻した記録の行: `undel:<key>`。値は `encodeRevivals`(その key の取り消した削除の名前の一覧)。 */
export const SYNC_KEY_UNDEL_PREFIX = 'undel:';
/** 1 つのノートについて憶える取り消しの数(古い物から捨てる)。 */
export const REVIVALS_PER_KEY = 8;

const revivalId = (key: string, device: string, seq: number): string => JSON.stringify([key, device, seq]);

/** 取り消された削除の記録を外す(判定に入れない)。 */
export function dropCancelled(tombs: readonly Tombstone[], revivals: Iterable<Revival>): Tombstone[] {
  const ids = new Set<string>();
  for (const r of revivals) ids.add(revivalId(r.key, r.device, r.seq));
  if (ids.size === 0) return [...tombs];
  return tombs.filter((t) => !ids.has(revivalId(t.key, t.device, t.seq)));
}

/** いま在るノートに残っている削除の記録 = ゴミ箱から戻した(その削除を取り消した)。 */
export function revivedOf(tombs: readonly Tombstone[], presentKeys: ReadonlySet<string>): Revival[] {
  return tombs.filter((t) => presentKeys.has(t.key)).map((t) => ({ key: t.key, device: t.device, seq: t.seq }));
}

/** 重なりを除いて足す(順は保つ。同じ名前は先の物を残す)。 */
export function mergeRevivals(...lists: ReadonlyArray<Iterable<Revival>>): Revival[] {
  const seen = new Set<string>();
  const out: Revival[] = [];
  for (const l of lists) {
    for (const r of l) {
      const id = revivalId(r.key, r.device, r.seq);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ key: r.key, device: r.device, seq: r.seq });
    }
  }
  return out;
}

/** 1 つの key の取り消しの一覧を行の値へ。`[[端末, 連番, 記録した日時], …]`(新しい物が後)。 */
export function encodeRevivals(list: ReadonlyArray<{ device: string; seq: number; at: string }>): string {
  return JSON.stringify(list.slice(-REVIVALS_PER_KEY).map((x) => [x.device, x.seq, x.at]));
}

export function decodeRevivals(v: string | null | undefined): Array<{ device: string; seq: number; at: string }> {
  if (typeof v !== 'string') return [];
  let raw: unknown;
  try {
    raw = JSON.parse(v);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: Array<{ device: string; seq: number; at: string }> = [];
  for (const x of raw) {
    if (!Array.isArray(x)) continue;
    const [d, s, at] = x as unknown[];
    if (!isDeviceId(d) || typeof s !== 'number' || !Number.isInteger(s) || s < 0) continue;
    out.push({ device: d, seq: s, at: typeof at === 'string' ? at : '' });
  }
  return out;
}

/**
 * 🔴 **取り消した版(#2374 / Q-061)**: 「取り込みを取り消す」でゴミ箱へ戻した、相手から受け取ったばかりのノートの版。
 *
 * - 取り消した端末は、これを同期のファイルで配る。読んだ端末は「その端末はこのノートを持っていない」と読み直し、
 *   前回の記録からそのノート(とつながり・印)の行を外す ── 外さないと、取り消した端末の全件のファイルに無いことを
 *   「相手が消した」と読んで、元の端末のノートまでゴミ箱へ移していた。
 * - 取り消した端末は、同じ字の版を相手から受け取らない(戻ってこないように)。字を直した新しい版は受け取る。
 * - ⚠ 省略可の欄。知らない古い版は読み飛ばす(今と同じ動き)。
 */
export interface UndoneMark {
  readonly key: string;
  /** 取り消した版の本文の指紋(字の比べにだけ使う)。 */
  readonly content: string;
}
/** 取り消した版の行: `undone:<lid>`。値は `{"c": 本文の指紋, "t": 記録した日時}`。 */
export const SYNC_KEY_UNDONE_PREFIX = 'undone:';
/** 🔴 版の印(#2378)。`mark:<lid>` = こちらの今の版の印と、読んだ印(`sync-marks.ts`)。 */
export const SYNC_KEY_MARK_PREFIX = 'mark:';

export function encodeUndone(content: string, at: string): string {
  return JSON.stringify({ c: content, t: at });
}

export function decodeUndone(key: string, v: string | null | undefined): (UndoneMark & { at: string }) | null {
  if (typeof v !== 'string' || key === '') return null;
  try {
    const r = JSON.parse(v) as { c?: unknown; t?: unknown };
    if (typeof r.c !== 'string' || r.c === '') return null;
    return { key, content: r.c, at: typeof r.t === 'string' ? r.t : '' };
  } catch {
    return null;
  }
}

/** 戻ったキー(いま在る)の墓標を外す。ゴミ箱から戻したノートが次の同期で消されないように。 */
export function dropRevived(tombs: readonly Tombstone[], presentKeys: ReadonlySet<string>): Tombstone[] {
  return tombs.filter((t) => !presentKeys.has(t.key));
}

const DAY_MS = 86_400_000;

/**
 * 古い墓標を捨てる。⚠ **ゴミ箱を空にしても呼ばない**(それは墓標の寿命と無関係)。期限(日)と件数でだけ捨てる。
 *
 * ⚠ **時計(`deletedAt`)を使うのはこの整理だけ**。同期の判定には使わない(時計ずれで取りこぼす / 上書きするため。
 *   ここでずれても、せいぜい墓標が早く / 遅く消えるだけで、内容は失われない ── 早く消えた場合は
 *   `docs` §12.1 の「全件の突き合わせ」へ戻る)。
 * - 期限: `deletedAt` が 180 日より前の物を捨てる(ちょうど 180 日は残す)。
 * - 件数: 上限を超えたら **`deletedAt` の古い順**に捨てる(端末をまたいだ連番は比べない)。
 * - `deletedAt` が無い / 読めない物: 古さが分からないので期限では捨てず、件数の整理では**いちばん古い扱い**(先に捨てる)。
 *   同じ古さのときはキーの昇順で決める(決定的)。
 */
export function pruneTombstones(tombs: readonly Tombstone[], nowMs: number): Tombstone[] {
  const limit = nowMs - TOMBSTONE_KEEP_DAYS * DAY_MS;
  const ms = (t: Tombstone): number => {
    const v = t.deletedAt ? Date.parse(t.deletedAt) : NaN;
    return Number.isNaN(v) ? -Infinity : v;
  };
  const alive = tombs.filter((t) => {
    const v = ms(t);
    return v === -Infinity || v >= limit;
  });
  const sorted = [...alive].sort((a, b) => {
    const d = ms(b) - ms(a);
    // -Infinity どうしの差は NaN になるので、先に等しさを見る
    if (ms(a) === ms(b)) return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    return d;
  });
  return sorted.slice(0, TOMBSTONE_MAX);
}
