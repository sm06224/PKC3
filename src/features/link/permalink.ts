/**
 * PKC Link — pure helpers for the 3 reference forms.
 *
 * Spec: PKC2: docs/spec/pkc-link-unification-v0.md (post-correction).
 *
 * The link layer separates **3 reference forms** (spec §3):
 *
 *   1. Internal Reference  — `entry:<lid>` / `asset:<key>`
 *      (handled by src/features/entry-ref/entry-ref.ts; not here)
 *   2. Portable PKC Reference — `pkc://<cid>/entry/<lid>[#<frag>]`
 *      Machine identifier used by paste conversion / cross-PKC
 *      marshalling. NOT clickable in external apps.
 *   3. External Permalink — `<base_url>#pkc?container=<cid>&entry=<lid>`
 *      The shareable, externally-clickable URL for Loop / Office /
 *      mail / note apps. Host URL + fragment query.
 *
 * This module owns parser / formatter for forms 2 and 3 and the
 * same-container check used by paste conversion. Form 1 lives
 * elsewhere because it predates this slice.
 *
 * Naming: the original draft conflated form 2 with "permalink".
 * The post-correction names are `*PortablePkcReference` and
 * `*ExternalPermalink`. The pre-correction `*Permalink` exports
 * remain as **@deprecated** aliases so older call sites keep
 * compiling; new call sites should use the renamed primaries.
 *
 * Invariants:
 *   - pure: no side effects, no DOM, no state, no I/O
 *   - safe: malformed input produces `null`, never throws
 *   - round-trip: `parseFoo(formatFoo(input)!)` is structurally
 *     equal to `input` modulo the optional `raw` field
 */

import { isRealCalendarDate } from '@features/schedule/schedule-date';
import { escapeLinkLabel } from '@features/markdown/link-format';

export const PKC_SCHEME = 'pkc://';

export type PkcRefKind = 'entry' | 'asset';

/**
 * Shared token shape with `src/features/entry-ref/entry-ref.ts`.
 * Mirrors spec §4 / §5.5 (token form is `[A-Za-z0-9_-]+`).
 */
const TOKEN_RE = /^[A-Za-z0-9_-]+$/;

// ─────────────────────────────────────────────────────────────────
// Form 2: Portable PKC Reference (`pkc://<cid>/<kind>/<id>[#<frag>]`)
// ─────────────────────────────────────────────────────────────────

/**
 * Structured view of a parsed Portable PKC Reference. `fragment`
 * includes the leading `#` so callers can treat it as an opaque
 * suffix. `raw` carries the original source string verbatim.
 */
export interface ParsedPortablePkcReference {
  readonly kind: PkcRefKind;
  readonly containerId: string;
  readonly targetId: string;
  /** Includes the leading `#`. Always absent for `kind: 'asset'`. */
  readonly fragment?: string;
  readonly raw: string;
}

/**
 * Minimal formatter input. `fragment` — when provided — must already
 * carry the leading `#`.
 */
export interface PortablePkcReferenceInput {
  readonly kind: PkcRefKind;
  readonly containerId: string;
  readonly targetId: string;
  readonly fragment?: string;
}

/**
 * Parse a canonical `pkc://` Portable PKC Reference string.
 *
 * Returns `null` for any shape mismatch: unknown scheme, missing
 * segments, invalid tokens, unknown kind, extra path segments, or
 * an asset reference carrying a fragment (assets have no sub-
 * locations, spec §5.2). Non-string input is also rejected.
 */
export function parsePortablePkcReference(
  raw: string,
): ParsedPortablePkcReference | null {
  if (typeof raw !== 'string') return null;
  if (!raw.startsWith(PKC_SCHEME)) return null;

  const rest = raw.slice(PKC_SCHEME.length);
  const hashIdx = rest.indexOf('#');
  const pathPart = hashIdx === -1 ? rest : rest.slice(0, hashIdx);
  const fragmentSuffix = hashIdx === -1 ? '' : rest.slice(hashIdx);
  // Bare `#` with no body is meaningless; normalise it away so
  // parse(format(parsed)) stays a fixed point.
  const fragment = fragmentSuffix === '#' ? '' : fragmentSuffix;

  const parts = pathPart.split('/');
  if (parts.length !== 3) return null;
  const [containerId, kindRaw, targetId] = parts;
  if (containerId === undefined || !TOKEN_RE.test(containerId)) return null;
  if (targetId === undefined || !TOKEN_RE.test(targetId)) return null;
  if (kindRaw !== 'entry' && kindRaw !== 'asset') return null;

  const kind: PkcRefKind = kindRaw;
  if (kind === 'asset' && fragment !== '') return null;

  return fragment === ''
    ? { kind, containerId, targetId, raw }
    : { kind, containerId, targetId, fragment, raw };
}

/**
 * Produce a canonical `pkc://` Portable PKC Reference from a
 * structured input. Returns `null` when any field violates the
 * grammar.
 */
export function formatPortablePkcReference(
  input: PortablePkcReferenceInput,
): string | null {
  if (input.kind !== 'entry' && input.kind !== 'asset') return null;
  if (!TOKEN_RE.test(input.containerId)) return null;
  if (!TOKEN_RE.test(input.targetId)) return null;

  const fragment = input.fragment;
  if (fragment !== undefined) {
    if (input.kind === 'asset') return null; // §5.2
    if (!fragment.startsWith('#') || fragment.length < 2) return null;
  }

  const base = `${PKC_SCHEME}${input.containerId}/${input.kind}/${input.targetId}`;
  return fragment === undefined ? base : `${base}${fragment}`;
}

// ─────────────────────────────────────────────────────────────────
// Form 3: External Permalink (`<base>#pkc?container=&entry=...`)
// ─────────────────────────────────────────────────────────────────

/**
 * Structured view of a parsed External Permalink. The `baseUrl`
 * field carries the host URL (everything before `#pkc?`) so a
 * receiver can reconstruct the same canonical form, and the
 * `kind` / `containerId` / `targetId` / `fragment` mirror the
 * Portable PKC Reference shape so `paste-conversion` can route
 * both forms through one demotion path.
 */
export interface ParsedExternalPermalink {
  readonly kind: PkcRefKind;
  readonly containerId: string;
  readonly targetId: string;
  /** Already-decoded value, no leading `#`. Always absent for assets. */
  readonly fragment?: string;
  readonly baseUrl: string;
  readonly raw: string;
}

/**
 * External Permalink formatter input.
 *
 * `baseUrl` should be the host URL with any pre-existing `#fragment`
 * already stripped (typically `window.location.href.split('#')[0]`).
 */
export interface ExternalPermalinkInput {
  readonly baseUrl: string;
  readonly kind: PkcRefKind;
  readonly containerId: string;
  readonly targetId: string;
  /** Fragment value with NO leading `#`. Optional, entry only. */
  readonly fragment?: string;
}

const PKC_FRAGMENT_PREFIX = '#pkc?';

/**
 * Parse an External Permalink (`<base>#pkc?container=&entry=...` or
 * `&asset=...`). Returns `null` on any malformed input. Order of
 * query keys is not enforced; encoding survives a single
 * `decodeURIComponent` round.
 */
export function parseExternalPermalink(raw: string): ParsedExternalPermalink | null {
  if (typeof raw !== 'string') return null;
  const idx = raw.indexOf(PKC_FRAGMENT_PREFIX);
  if (idx === -1) return null;

  const baseUrl = raw.slice(0, idx);
  if (baseUrl === '') return null;

  const queryString = raw.slice(idx + PKC_FRAGMENT_PREFIX.length);
  if (queryString === '') return null;

  // Tolerate both `&` and `;` separators; URLSearchParams handles
  // standard URL encoding once.
  const params = new URLSearchParams(queryString);
  const containerId = params.get('container');
  if (!containerId || !TOKEN_RE.test(containerId)) return null;

  const entryId = params.get('entry');
  const assetId = params.get('asset');
  // Exactly one of entry / asset must be present.
  if ((entryId == null) === (assetId == null)) return null;

  let kind: PkcRefKind;
  let targetId: string;
  if (entryId != null) {
    kind = 'entry';
    targetId = entryId;
  } else {
    // assetId is non-null per the XOR guard above.
    kind = 'asset';
    targetId = assetId as string;
  }
  if (!TOKEN_RE.test(targetId)) return null;

  const rawFragment = params.get('fragment');
  if (kind === 'asset' && rawFragment != null) return null;
  const fragment = rawFragment ?? undefined;

  return fragment === undefined
    ? { kind, containerId, targetId, baseUrl, raw }
    : { kind, containerId, targetId, fragment, baseUrl, raw };
}

/**
 * Produce an External Permalink from `baseUrl` + structured input.
 *
 * The `baseUrl` is appended verbatim — the caller is responsible
 * for stripping any pre-existing `#` fragment before calling. We
 * intentionally do NOT silently strip it here so a stale fragment
 * doesn't get hidden inside the produced URL.
 */
export function formatExternalPermalink(
  input: ExternalPermalinkInput,
): string | null {
  if (input.kind !== 'entry' && input.kind !== 'asset') return null;
  if (!TOKEN_RE.test(input.containerId)) return null;
  if (!TOKEN_RE.test(input.targetId)) return null;
  if (typeof input.baseUrl !== 'string' || input.baseUrl === '') return null;
  if (input.baseUrl.includes('#')) return null;

  const fragment = input.fragment;
  if (fragment !== undefined) {
    if (input.kind === 'asset') return null;
    if (fragment === '') return null;
  }

  // Build query in canonical order: container → entry|asset → fragment.
  const parts: string[] = [
    `container=${encodeURIComponent(input.containerId)}`,
    `${input.kind}=${encodeURIComponent(input.targetId)}`,
  ];
  if (fragment !== undefined) {
    parts.push(`fragment=${encodeURIComponent(fragment)}`);
  }
  return `${input.baseUrl}${PKC_FRAGMENT_PREFIX}${parts.join('&')}`;
}

// ─────────────────────────────────────────────────────────────────
// Form 3b: View deep link (`<base>#pkc?view=<name>`)
// ─────────────────────────────────────────────────────────────────

/**
 * 🔴 **「この画面で開く」のディープリンク**(#300 段②、2026-08-22)。
 *
 * ## なぜ要るか
 *
 * 組み込みアプリ(カレンダー / やることの板 / 2 ペイン)を**別窓で開く**とき、
 * 窓に「どの面を出すか」を伝える口が要る。⚠ その口を**クエリパラメータの
 * 切替**にしてはいけない ── user 指示 2026-08-07(不可侵)は
 * 「クエリパラメータを読んでよいのは **flag の解決**と
 * **パーマリンク / ディープリンク**だけ」と定めている。
 * 🔑 だから**ディープリンクとして**足す ── 既存の External Permalink と
 * 同じ `#pkc?` の断片を使い、`view` という key を 1 つ増やすだけにする。
 *
 * ## この関数の受け持ち
 *
 * ⚠ **文字列を読むだけ。** この file は「pure: no side effects, no DOM,
 * no state, no I/O」を名乗っている(冒頭)ので、`location` は読まない ──
 * 読むのは adapter(`src/adapter/platform/deep-link.ts`)である。
 * ⚠ **面の名前が正しいかは判定しない**(`ViewMode` は adapter 層の型で、
 * features からは引けない)。ここは**綴りの検査まで**で、実在の照合は呼び側。
 *
 * ## 受ける形
 *
 * - `…#pkc?view=calendar` → `'calendar'`
 * - `…#pkc?container=c1&entry=e1&view=dual` → `'dual'`(他の key と併記できる)
 * - `#pkc?view=calendar` → `'calendar'`(⚠ base が無い断片だけでも受ける ──
 *   `location.hash` はこの形で来る)
 * - `view` が無い / 空 → `null`
 *
 * ⚠ **綴りの検査はしない**(2026-08-22 に外した)。初稿は `TOKEN_RE` で弾いて
 * いたが、そうすると `#pkc?view=カレンダー`(綴りを日本語で書いた形)が
 * **`null` と見分けがつかず、呼び側は黙って本文を開く**しかなかった ──
 * 動線レビューが「断り文が絶対に効かない書き方へ誘導する」として拾った当の穴である。
 * 🔑 ここは**取り出すだけ**にして、「使える名前か」の判定と**断り文**は呼び側へ寄せる。
 */
export function parseViewDeepLink(raw: string): string | null {
  const view = hashParams(raw)?.get('view') ?? null;
  return view === null || view === '' ? null : view;
}

/**
 * 🔴 **「取り込みに来た」という合図**(#194 / C-3、2026-08-25)。
 *
 * Bookmarklet は `…#pkc?capture=1` で PKC3 を開く。⚠ **中身は 1 バイトも運ばない** ──
 * 記事の本文をアドレスに載せると、①長さの上限(2,000〜8,000 字)に当たる
 * ②**ブラウザの履歴に本文が残る**。PKC2 は `?pkc-snapshot=<base64>` で運んでいたが、
 * PKC3 は**クエリを抜け穴にしない**(不可侵指示 2026-08-07)し、上の 2 つも避けたい。
 * 🔑 だから断片は**合図だけ**にして、中身は `postMessage` で受ける。
 *
 * ⚠ 値は見ない(`capture` が在るかだけ)── 外から来た字を判定に使わない。
 */
export function isCaptureDeepLink(raw: string): boolean {
  return hashParams(raw)?.has('capture') === true;
}

/**
 * 断片の `#pkc?` から先を読む。⚠ **綴りの検査はしない**(呼び側の仕事)。
 * @returns 断片が `#pkc?` を持たなければ `null`
 */
function hashParams(raw: string): URLSearchParams | null {
  if (typeof raw !== 'string') return null;
  const idx = raw.indexOf(PKC_FRAGMENT_PREFIX);
  if (idx === -1) return null;
  return new URLSearchParams(raw.slice(idx + PKC_FRAGMENT_PREFIX.length));
}

/**
 * 🔴 **本文の見出しへの飛び先か**(`#<id>`。#693、2026-09-04)。
 *
 * ⚠ 目次(`:::toc`)と脚注のリンクは素の `<a href="#…">` なので、押すと
 * ブラウザが**断片を丸ごと入れ替える** ── `#pkc?container=…&entry=…` が
 * `#midashi-1` になる。それを「PKC の断片が消えた」と読む側と、
 * 「見出しへ飛んだだけ」と読む側を分けるための判定である。
 * 🔑 **`#pkc?` を持たない、空でない断片**が見出しの飛び先である
 * (`#` だけの断片は「消した」であって飛び先ではない)。
 */
export function isHeadingAnchor(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  return raw.length > 1 && raw.startsWith('#') && !raw.includes(PKC_FRAGMENT_PREFIX);
}

/**
 * 🔴 **どのノートを見ていたか**(#300 段③ の直し、2026-08-22)。
 *
 * ⚠ 直す前は、別窓のカレンダーが **`selectedLid === null` で立ち上がっていた** ──
 * 開いた瞬間の帯は「日を押す前に、左の一覧からノートを選んでください」で、
 * user は**さっきまで読んでいたノートを探し直す**しかなかった
 * (`render/calendar.ts` の帯。動線レビュー 2026-08-22)。
 * 🔑 だから**連れて行く**。`container` と `entry` は External Permalink が
 * 既に定めている key なので、**新しい綴りを作らない**(§7)──
 * 出来上がる断片 `#pkc?container=c1&entry=e1&view=calendar` は、
 * `view` を落とせばそのまま**正しい External Permalink** である。
 *
 * ⚠ **`container` が要る。** 片方だけでは受けない ── 別の container の lid を
 * 拾うと、**偶然の一致で無関係なノートを選ぶ**(`SYS_BOOTED` が `cid` を
 * 突き合わせているのと同じ理由)。
 */
export function parseViewDeepLinkEntry(
  raw: string,
): { containerId: string; lid: string } | null {
  const params = hashParams(raw);
  if (params === null) return null;
  const containerId = params.get('container');
  const lid = params.get('entry');
  if (containerId === null || lid === null) return null;
  if (!TOKEN_RE.test(containerId) || !TOKEN_RE.test(lid)) return null;
  return { containerId, lid };
}

/**
 * 🔴 **添付を名指したリンク**(`#pkc?container=<cid>&asset=<asset_key>`。2026-10-11)。
 *
 * ⚠ ノート(`parseViewDeepLinkEntry`)と**同じ作法**: `container` が要る(別の PKC の入れ物の
 * 添付を、偶然の一致で開かない)。`entry` と併記されていたらノートを優先する(=ここでは `null`)。
 * 🔑 作る側は `formatExternalPermalink({ kind: 'asset' })` ── 綴りの正本は 1 か所。
 */
export function parseViewDeepLinkAsset(
  raw: string,
): { containerId: string; assetKey: string; ownerLid: string | null } | null {
  const params = hashParams(raw);
  if (params === null) return null;
  const containerId = params.get('container');
  const assetKey = params.get('asset');
  if (containerId === null || assetKey === null) return null;
  if (params.get('entry') !== null) return null;
  if (!TOKEN_RE.test(containerId) || !TOKEN_RE.test(assetKey)) return null;
  // 🔴 `owner` = コピーしたときに見ていた添付ノート(添付の key は中身の hash なので、同じ file を
  //   2 つのノートに付けると持ち主が 2 つになる ── 逆引きだけでは別のノートが開きうる)。綴りが通らなければ無かったことにする
  const owner = params.get('owner');
  return { containerId, assetKey, ownerLid: owner !== null && TOKEN_RE.test(owner) ? owner : null };
}

/** 見出しを指す `fragment` の頭。⚠ 本文の参照(`entry:<lid>#h/<id>`)の `#` 以降と同じ綴り。 */
export const SECTION_FRAGMENT_PREFIX = 'h/';

/**
 * 🔴 **ノートの中の場所を名指したリンク**(`…&entry=<lid>&fragment=h/<見出しの id>`。#1559)。
 *
 * ログの 1 行(`## <日時>` の節)は、本文では**見出し**である。ログの行に ID は無い(本文は Markdown で、
 * 行の識別は見出しの id)ので、本文に貼る参照(`entry:<lid>#h/<id>`)と**同じ綴り**を `fragment` に載せる
 * (新しい記法を作らない)。`h/` 以外の綴り(PKC2 の `log/<id>` など)は `unknown` で返す ── 呼び側が
 * 「ノートは開けたが場所は読めなかった」と理由を出せるように、黙って捨てない。
 * ⚠ 値は整えない(取り出すだけ)。空 / 無いは `null`。
 */
export function parseViewDeepLinkFragment(
  raw: string,
): { kind: 'section'; slug: string } | { kind: 'unknown'; raw: string } | null {
  const fragment = hashParams(raw)?.get('fragment') ?? null;
  if (fragment === null || fragment === '') return null;
  if (fragment.startsWith(SECTION_FRAGMENT_PREFIX) && fragment.length > SECTION_FRAGMENT_PREFIX.length) {
    return { kind: 'section', slug: fragment.slice(SECTION_FRAGMENT_PREFIX.length) };
  }
  return { kind: 'unknown', raw: fragment };
}

/** 断片から場所の指定(`fragment`)だけを落とす(開いた後に残すと、`F5` のたびに同じ行へ戻る)。 */
export function dropViewFragmentFromHash(raw: string): string {
  return dropHashKeys(raw, ['fragment']);
}

/** 断片から添付の指定(`asset`)だけを落とす(開いた後に残すと、`F5` のたびに同じ添付へ戻る)。 */
export function dropAssetFromHash(raw: string): string {
  return dropHashKeys(raw, ['asset', 'owner']);
}

/**
 * 🔴 **1 回限りの合図**(#300 段③ の直し、2026-08-22)。
 *
 * ## なぜ要るか ── 「名乗りを聞く」では誤爆する
 *
 * ⚠ 初稿は「PKC が起動時に撒く `hello` / `holder-here` を 2.5 秒待つ」だった。
 * ところが**その放送は自分の窓のものとは限らない** ── 着地前レビューが
 * 数え上げた誤爆経路は **4 つ**あり、docstring が書いていたのは 1 つだけだった:
 *
 * | | 誰の名乗りか |
 * |---|---|
 * | a | 別のタブ / 窓が起動した(唯一書いてあった経路) |
 * | b | a に holder が返す `holder-here` |
 * | c | **自タブの昇格**(待っている 2.5 秒の間に本体タブが閉じる) |
 * | d | **「別のタブで開いています…」の待機画面が 2 秒ごとに再接続する** |
 *
 * ⚠ 誤爆すると「開いた」と読むので、**退避もせず理由も出ない** ──
 * ポップアップを塞がれた user から見ると**完全に無言の dead click** である。
 *
 * 🔑 だから**こちらが渡した合図が返ってきたときだけ**「開いた」と読む。
 * 合図は開く URL に載せ(`w=`)、開いた窓が**起動のいちばん最初に**放送する。
 * ⚠ 合図は**使ったらアドレスから外す**(`dropViewWindowToken`)── ブックマークに
 * 焼き付くと、次に開いたときに誰も聞いていない放送を撒く。
 */
export function parseViewWindowToken(raw: string): string | null {
  const token = hashParams(raw)?.get('w') ?? null;
  return token === null || token === '' ? null : token;
}

/**
 * 🔴 **断片から `view` だけを落とす**(#300 段②のレビュー、2026-08-22)。
 *
 * ⚠ 初稿は「断片ごと落とす」だった ── `#pkc?container=c1&entry=e1&view=dual` の
 * ように**併記された相手を道連れにする**。いま `container` / `entry` の消費者は
 * 0 件なので実害は出ていないが、`parseViewDeepLink` の docstring と
 * `tests/adapter/deep-link.test.ts` は**併記できると書いている** ── 段③ で必ず踏む。
 *
 * @returns 落とした後の断片(先頭 `#` 付き)。⚠ **何も残らなければ空文字**
 *   (`#pkc?` だけの断片をアドレスに残さない)
 */
export function dropViewFromHash(raw: string): string {
  // ⚠ 合図(`w`)も一緒に落とす ── 面を離れたら、その窓は「開いたか」を
  //    もう誰にも聞かれない。⚠ `container` / `entry` は**残す**
  //    (そのノートを見ているのは本当なので、正しい External Permalink になる)
  return dropHashKeys(raw, ['view', 'w']);
}

/**
 * 🔴 **合図だけを落とす**(#300 段③ の直し)。⚠ `view` は残す ──
 * 合図は**放送した瞬間に用済み**だが、面はまだ見ている(`F5` で戻れる /
 * `Ctrl+D` がそのまま効く、という段② の裁定)。
 */
export function dropViewWindowToken(raw: string): string {
  return dropHashKeys(raw, ['w']);
}

/**
 * 🔴 **「探す」で当たった語**(#1102 段①)。
 *
 * 「探す」の結果の行から別のウィンドウでノートを開くとき、**どの語で探していたか**を
 * 連れて行く ── 開いた窓が、本文の中の当たった所へ送って塗るために要る。
 * ⚠ **使ったらアドレスから外す**(`dropViewFindFromHash`)── 栞や `F5` に探していた語が
 *   焼き付くと、次に開くたびに本文が塗られる(頼んでいない見え方の変更)。
 * ⚠ 値は**整えない**(整えるのは受け側の `normalizeFindQuery` ── features/filter)。
 *   ここは取り出すだけ。空 / 無いは `null`。
 */
export function parseViewDeepLinkFind(raw: string): string | null {
  const find = hashParams(raw)?.get('find') ?? null;
  return find === null || find === '' ? null : find;
}

/**
 * 🔴 **予定の面を「週」「月」で開く合図**(`sched=week` / `sched=month`、任意で `day=YYYY-MM-DD`。#855 段 A-2)。
 *
 * 左の列は狭くて 7 日を並べられないので、「週」は別のウィンドウで開く ── 開いた窓が起動で読んで
 * 見せ方を「週」にする。⚠ 使ったらアドレスから外す(`dropViewScheduleFromHash`)── 栞や `F5` に
 * 焼き付くと、次に開くたびに見せ方を奪う(頼んでいない見え方の変更)。
 * ⚠ 受けるのは `week` / `month` だけ。日付は実在する日だけ(`2026-02-30` は捨てる ── 別の日へ寄せない)。
 *   読めない値は丸ごと `null`(半分だけ拾わない)。
 */
export function parseViewDeepLinkSchedule(
  raw: string,
): { readonly mode: 'week' | 'month'; readonly day: string | null } | null {
  const params = hashParams(raw);
  const mode = params?.get('sched');
  if (params === null || (mode !== 'week' && mode !== 'month')) return null;
  const day = params.get('day');
  if (day === null || day === '') return { mode, day: null };
  return isScheduleDay(day) ? { mode, day } : { mode, day: null };
}

/** 🔴 **予定の見せ方の合図だけを落とす**(#855 段 A-2)。⚠ `container` / `entry` / `view` は残す。 */
export function dropViewScheduleFromHash(raw: string): string {
  return dropHashKeys(raw, ['sched', 'day']);
}

/** 🔴 **探していた語だけを落とす**(#1102 段①)。⚠ `container` / `entry` / `view` は残す。 */
export function dropViewFindFromHash(raw: string): string {
  return dropHashKeys(raw, ['find']);
}

/**
 * 🔴 **住所を、いま見ているノートへ追随させる**(#689、2026-09-04)。
 *
 * ## ⚠ なぜ要るか ── 住所が黙って嘘になる
 *
 * `dropViewFromHash` は `container` / `entry` を**わざと残す**(すぐ上)。
 * ところが残した後は**誰も更新していなかった**ので、その窓で別のノートを開いた
 * 瞬間に「いまこのノートを見ている」という住所の主張が嘘になる ──
 * ⚠ **`F5` で 30 分前のノートへ戻され、`Ctrl+D` の栞もそちらを指す**。
 *
 * 🔑 だから **`view` と同じ規律をノートにも当てる**:面は「離れたら消す」、
 * ノートは**移った先へ書き換える**(#689 案 B)。消さないのは、
 * ノートの住所は**離れたのではなく移っただけ**だからである。
 *
 * ## 🔴 名乗っていない断片に、住所を生やさない
 *
 * ⚠ いま `container`+`entry` を名指していない窓 ── ふつうに開いた本体のタブ ──
 * では**何もしない**。生やすと、いままで素だったアドレスが
 * **全 user の画面で操作のたびに伸びる**(誰も頼んでいない見え方の変更である)。
 *
 * ## 🔴 **別の PKC の入れ物なら、1 バイトも触らない**(#689 動線レビュー 欠陥 1)
 *
 * ⚠ 読む側の門は **2 段**ある:①綴り(`parseViewDeepLinkEntry`)②**この PKC の
 * 入れ物か**(`main.ts` の `cid !== containerId` で捨てる)。⚠ 1 稿目は
 * **①しか検めていなかった**ので、他人の PKC のリンクを開いたタブで自分のノートを
 * 選ぶと、住所が **`container=他人 & entry=自分の lid`** という
 * **どこも指さない形**に化けた ── `Ctrl+D` すると「開くがノートは 1 件も出ない」
 * 栞ができ、しかも**もらったリンクの原文まで上書きされて消える**。
 * 🔑 **書く側の門を、読む側の 2 段と揃える**(CLAUDE.md § 7 ── 同じ問いに
 * 答える口を 2 つ作らない)。⚠ 揃えないと、この file 自身が下で戒めている
 * 「アドレスは変わるのに `F5` では拾われない」を**自分で作る**ことになる。
 *
 * @param containerId いまこの PKC が開いている入れ物(`AppState.cid`)。
 *   ⚠ **`null`(まだ開いていない窓)では何もしない** ── 下の不一致で弾かれる
 * @returns 書き換えた後の断片(先頭 `#` 付き)。⚠ 条件を満たさなければ **`raw` のまま**
 */
export function setHashEntry(raw: string, containerId: string | null, lid: string): string {
  if (typeof raw !== 'string') return '';
  // ⚠ 綴りを検める ── 読む側(`parseViewDeepLinkEntry`)が受けない字を書き込むと、
  //   アドレスは変わるのに `F5` では拾われない(いちばん気づけない壊れ方)
  if (!TOKEN_RE.test(lid)) return raw;
  const here = parseViewDeepLinkEntry(raw);
  /**
   * 🔑 ①名乗っているか ②**この PKC の入れ物か** ── 読む側と同じ 2 段。
   *
   * ⚠ **`containerId === null` を別に書かない**(2026-09-04、変異試験 N2 が
   *   SURVIVED で教えた)── 断片の `container` は必ず実のある綴りなので、
   *   `null` は下の不一致で**必ず弾かれる**。1 稿目はここに `containerId === null ||`
   *   と書いていたが、**外しても振る舞いは 1 ビットも変わらなかった** =
   *   no-op である(CLAUDE.md「『これが無いと壊れる』と書く前に、外して壊れるのを見る」)。
   */
  if (here === null || here.containerId !== containerId) return raw;
  const idx = raw.indexOf(PKC_FRAGMENT_PREFIX);
  const params = new URLSearchParams(raw.slice(idx + PKC_FRAGMENT_PREFIX.length));
  // ⚠ `set` は**その場で置き換える**ので、`view` / `w` の並びは動かない
  params.set('entry', lid);
  return `${raw.slice(0, idx)}${PKC_FRAGMENT_PREFIX}${params.toString()}`;
}

function dropHashKeys(raw: string, keys: readonly string[]): string {
  if (typeof raw !== 'string') return '';
  const idx = raw.indexOf(PKC_FRAGMENT_PREFIX);
  if (idx === -1) return raw;
  const params = new URLSearchParams(raw.slice(idx + PKC_FRAGMENT_PREFIX.length));
  for (const key of keys) params.delete(key);
  const rest = params.toString();
  const before = raw.slice(0, idx);
  return rest === '' ? before : `${before}${PKC_FRAGMENT_PREFIX}${rest}`;
}

/**
 * `<base>#pkc?view=<name>` を組む。
 *
 * ⚠ `formatExternalPermalink` と同じ作法で、**`baseUrl` に `#` が残っていたら
 * 断る** ── 黙って剥がすと、古い断片が新しい URL の中に隠れる。
 *
 * 🔴 **`view` は `null` でもよい**(#685 段②、2026-09-04)── 付箋の窓は
 *   「面」ではなく**ノートそのもの**を開くので、`view=` を載せない。
 * ⚠ そのときは **`container` + `entry` が必ず要る** ── 行き先の無い断片
 *   (`#pkc?w=…` だけ)は、開いた窓が**何も選ばずに立ち上がる**だけである。
 */
export interface ViewDeepLinkInput {
  /** 見ていたノート。⚠ **`containerId` と対**でしか受けない(上の理由)。 */
  readonly containerId?: string;
  readonly entry?: string;
  /** 1 回限りの合図(`w`)。開いた窓が起動の最初に放送して返す。 */
  readonly token?: string;
  /**
   * 🔴 **「探す」で当たった語**(`find`。#1102 段①)。⚠ ノート(`container`+`entry`)と
   * 一緒にだけ運ぶ ── 行き先の無い語は意味が無いので、ノートが載らなかったときは落とす。
   */
  readonly find?: string;
  /**
   * 🔴 **予定の面を開く見せ方**(`sched` / `day`。#855 段 A-2)。⚠ 面が `schedule` のときだけ運ぶ
   * (他の面には意味が無い)。`day` は実在する日だけ。
   */
  readonly schedule?: { readonly mode: 'week' | 'month'; readonly day: string | null };
}

export function formatViewDeepLink(
  baseUrl: string,
  view: string | null,
  input: ViewDeepLinkInput = {},
): string | null {
  if (typeof baseUrl !== 'string' || baseUrl === '') return null;
  if (baseUrl.includes('#')) return null;
  if (view !== null && !TOKEN_RE.test(view)) return null;
  const parts: string[] = [];
  // ⚠ 並びは External Permalink と揃える(container → entry → …)
  const { containerId, entry, token } = input;
  let carried = false;
  if (containerId !== undefined && entry !== undefined) {
    // ⚠ **綴りが通らないノートは黙って落とす** ── 面そのものは開けるべきである
    //    (「連れて行けなかった」だけで窓が開かないほうが困る)
    if (TOKEN_RE.test(containerId) && TOKEN_RE.test(entry)) {
      parts.push(`container=${encodeURIComponent(containerId)}`);
      parts.push(`entry=${encodeURIComponent(entry)}`);
      carried = true;
    }
  }
  /**
   * 🔴 **面を指さないなら、ノートが要る**(#685 段②)。
   * ⚠ ここを緩めると `#pkc?w=<合図>` だけの断片が組めてしまい、開いた窓は
   *   **何も選ばずに立ち上がる**(付箋のつもりが空の PKC になる)。
   *   🔑 面のときは今までどおり**落としてでも開く** ── 面そのものは開くべきなので。
   */
  if (view === null && !carried) return null;
  if (view !== null) parts.push(`view=${encodeURIComponent(view)}`);
  if (token !== undefined && TOKEN_RE.test(token)) parts.push(`w=${encodeURIComponent(token)}`);
  /**
   * ⚠ ノートが載ったときだけ(上の理由)。空は載せない。
   * 🔴 **探す面(`view=search`)は例外**(#2216 の 5)── 開いた窓が「探す」の欄にこの語を入れて、
   *   抜粋つきの結果を出す。行き先はノートではなく面なので、ノートが無くても運ぶ。
   */
  if ((carried || view === 'search') && input.find !== undefined && input.find !== '')
    parts.push(`find=${encodeURIComponent(input.find)}`);
  if (view === 'schedule' && input.schedule !== undefined) {
    parts.push(`sched=${input.schedule.mode}`);
    const day = input.schedule.day;
    if (day !== null && isScheduleDay(day)) parts.push(`day=${encodeURIComponent(day)}`);
  }
  return `${baseUrl}${PKC_FRAGMENT_PREFIX}${parts.join('&')}`;
}

/**
 * 🔴 **貼り付けた素のパーマリンクを、内部リンクの markdown にする**(#251)。
 *
 * ## なぜ要るか ── 描くときの降ろしだけでは届かない形がある
 *
 * PKC3 は `pkc://<自分>/entry/<lid>` を**描くときに**内部リンクへ降ろす
 * (`markdown-render.ts`)。⚠ ただしそれが効くのは **markdown がリンクとして
 * 読んだとき**だけである ── 実測:
 *
 * | 本文 | 描いた結果 |
 * |---|---|
 * | `[章](pkc://c1/entry/n1)` | ✅ 内部リンク |
 * | `<pkc://c1/entry/n1>` | ✅ 内部リンク |
 * | 🔴 `pkc://c1/entry/n1`(素) | ❌ **ただの文字** |
 *
 * 🔑 そして **「素」が user のいちばんやる形**である(パーマリンクをコピーして
 * 本文へ貼る)。PKC2 の `maybeHandlePkcPermalinkPaste` が拾っていたのもここだけ。
 *
 * ## 触らない条件(⚠ 迷ったら触らない ── 貼った字は user の物である)
 *
 * - **クリップボードが 1 本のパーマリンクだけでない**とき(前後に文があるなど)
 *   ── 散文を書き換えない
 * - **別のコンテナ宛**のとき ── それは「持ち運べる参照」であって内部リンクではない
 * - **題名を引けない lid** のとき ── 在りもしないノートの題名を書かない
 * - `entry` 以外(`asset`)のとき
 *
 * @param plain クリップボードの平文
 * @param ctx `containerId` = いまの入れ物 / `titleOf` = lid → 題名(無ければ `null`)
 * @returns 差し込む markdown。触らないなら `null`
 */
export function convertPastedPermalink(
  plain: string,
  ctx: {
    readonly containerId: string | null;
    readonly titleOf: (lid: string) => string | null;
  },
): string | null {
  if (ctx.containerId === null) return null;
  const raw = plain.trim();
  /**
   * ⚠ **空白が 1 つでも在れば触らない。**
   *
   * 「前後に文が付いた形」は `parsePortablePkcReference` が既に落とす
   * (`TOKEN_RE` に空白が無い)ので、**ここが本当に効くのは断片のほう**である
   * ── `pkc://c1/entry/n1#log/a b` は**断片だけ綴りを検めない**ので parse は通り、
   * 素直に組むと `[題名](entry:n1#log/a b)` という**壊れたリンク**になる
   * (markdown の宛先に空白は置けない)。
   * ⚠ この行は変異試験 P3 が **SURVIVED** で教えてくれた ── 1 稿目の test は
   *   parse 側が落とす形しか見ておらず、**この行が守っている当の形を見ていなかった**。
   */
  if (raw === '' || /\s/.test(raw)) return null;
  /**
   * 🔴 **「リンクをコピー」が渡す URL(`<アドレス>#pkc?container=…&entry=…`)も同じ扱い**。
   *   ⚠ 以前は `pkc://` だけを見ていたので、**この PKC 自身が渡した URL を本文へ貼り戻すと**
   *   ただの文字になっていた。外の形は断片に `#` を持たないので、ここで `#` を付けて揃える。
   *   別の入れ物宛は下の同じ門で触らない。
   */
  let target: { kind: string; containerId: string; targetId: string; fragment: string } | null = null;
  const portable = parsePortablePkcReference(raw);
  if (portable !== null) {
    target = { ...portable, fragment: portable.fragment ?? '' };
  } else {
    const external = parseExternalPermalink(raw);
    if (external !== null) {
      // ⚠ 外の形の断片は decode 済み ── 空白が混じる字は宛先に置けないので触らない
      if (external.fragment !== undefined && /\s/.test(external.fragment)) return null;
      target = { ...external, fragment: external.fragment === undefined || external.fragment === '' ? '' : `#${external.fragment}` };
    }
  }
  if (target === null || target.kind !== 'entry') return null;
  if (target.containerId !== ctx.containerId) return null;
  const title = ctx.titleOf(target.targetId);
  if (title === null || title === '') return null;
  return `[${escapeLinkLabel(title)}](entry:${target.targetId}${target.fragment})`;
}

/**
 * 🔴 合図の `day` として受ける日(#855 段 A-2)。実在する日で、**年が 4 桁(1000 年以降)**。
 * ⚠ `0050-01-01` は実在の日として通るが、`new Date(50, …)` は 1950 年へ寄せる ── 別の日を見せない。
 */
function isScheduleDay(day: string): boolean {
  return isRealCalendarDate(day) && Number(day.slice(0, 4)) >= 1000;
}


// ─────────────────────────────────────────────────────────────────
// Form 3c: GPU グラフの別ウィンドウ(`<base>#pkc?chart=<token>`。v4.1 PR-9、#2095 後半)
// ─────────────────────────────────────────────────────────────────

/** 別ウィンドウの合図の綴り(8〜64 字の `[A-Za-z0-9_-]`)。⚠ 外から来た字を判定に使わない ── 綴りが外れたら `null`。 */
const CHART_POPOUT_TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * 🔴 **GPU グラフの別ウィンドウを開くアドレス**(`<base>#pkc?chart=<token>`)。
 * ⚠ クエリ(`?…`)は使わない ── 断片の `#pkc?` だけ(`tests/features/flags.test.ts` の「クエリを抜け穴にしない」)。
 * ⚠ 中身(グラフのデータ)は 1 バイトも載せない ── 合図だけ。データは `BroadcastChannel` で渡す(`gpu-chart-sync.ts`)。
 * @returns base に `#` が在る・合図の綴りが外れる → `null`
 */
export function formatChartPopoutLink(baseUrl: string, token: string): string | null {
  if (typeof baseUrl !== 'string' || baseUrl === '' || baseUrl.includes('#')) return null;
  if (typeof token !== 'string' || !CHART_POPOUT_TOKEN_RE.test(token)) return null;
  return `${baseUrl}${PKC_FRAGMENT_PREFIX}chart=${token}`;
}

/** 断片から GPU グラフの別ウィンドウの合図を読む(`#pkc?chart=<token>`)。綴りが外れたら `null`。 */
export function parseChartPopoutLink(raw: string): string | null {
  const token = hashParams(raw)?.get('chart') ?? null;
  return token !== null && CHART_POPOUT_TOKEN_RE.test(token) ? token : null;
}
