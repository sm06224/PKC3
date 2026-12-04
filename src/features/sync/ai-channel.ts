/**
 * 🔴 **AI ピア連携のチャネル**(#2160 段 2)── 通常の端末間の同期(E2E 暗号化オン)とは別の置き場・暗号化方針・共有範囲・LED を持つ 2 系統目。
 *
 * ## なぜ分けるか
 * - 通常の同期の置き場が暗号化されていると、平文の AI の差分を取り込めない(`docs/ai-sync-peer.md`)。分ける前は
 *   「通常の同期の暗号化を切るか、AI ピアを諦めるか」の二者択一だった。
 * - 🔴 **旧版 PKC3 の fail-open の構造的な解消**: `peerKind` を知らない旧版は、通常の同期の置き場に AI の差分が在ると確認なしに
 *   取り込みうる。AI の差分を AI 専用の置き場にだけ置けば、通常の同期の置き場には AI の差分が載らない(旧版の端末はそもそも読まない)。
 *
 * ## ここが持つ判断(1 か所)
 * - 保存の名前空間(`aiChannelStorageKey`)── 同期フォルダの記録・鍵の保管(認証情報・暗号化キー)・排他の名前を通常の `cid` と分ける。
 * - 端末ローカルの鍵(`pkc3.sync-ai` / `pkc3.sync-ai-history` / `pkc3.sync-ai-scope`)。⚠ 設定ファイルでは運ばない(`SKIPPED_KEYS`)。
 * - 同じ置き場の判定(`sameRemotePlace`)── 通常の同期と AI 連携が同じ S3 の(エンドポイント・バケット・置き場)/ 同じ WebDAV の URL に
 *   繋ごうとしたら、保存の前に断る(暗号化した置き場へ平文の差分を混ぜない)。
 * - 共有範囲(`AiShareScope`)── 既定は「選んだフォルダ・ノートだけ(初期 0 件)」。0 件の間は書き出さない。
 * - 確認方針(`aiChannelNeedsReview`)── AI 連携で届いた差分は、名乗り(`peerKind`)に依らず既定で毎回確認する。
 *
 * ⚠ pure module(保存は adapter の `SyncAiScopeStore` など)。
 */
import { isReservedSyncLid } from './sync-guard';
import type { PeerPref } from './sync-peers';

/** 設定「AI ピア連携を使う」の鍵(`'1'` = 入)。⚠ 端末ごと(`SKIPPED_KEYS`)。既定は切。 */
export const SYNC_AI_ENABLED_KEY = 'pkc3.sync-ai';
/** AI 連携の直近の同期の記録(通常の `pkc3.sync-history` とは別)。 */
export const SYNC_AI_HISTORY_KEY = 'pkc3.sync-ai-history';
/** AI 連携に載せるノートの範囲(通常の選択同期とは別)。 */
export const SYNC_AI_SCOPE_KEY = 'pkc3.sync-ai-scope';

/** 設定画面の節の名前(画面・メッセージ・お知らせで同じ字)。 */
export const SYNC_AI_LABEL = 'AI ピア連携';
/** LED・状態の 1 行の系統の名前(`syncIndicatorState` の `subject`)。 */
export const SYNC_AI_SUBJECT = 'AI 連携';
/** 設定のチェックの字。 */
export const SYNC_AI_ENABLED_LABEL = 'AI ピア連携を使う';
/** 「AI 連携をやめる」ボタンの字。 */
export const SYNC_AI_STOP_LABEL = 'AI 連携をやめる';
/** オンにしたときの知らせ。 */
export const SYNC_AI_ON_NOTICE = 'AI ピア連携をオンにしました。置き場(同期フォルダ・WebDAV・S3 互換)と、AI へ渡すノートを選んでください';
/** メッセージの頭(どちらの系統の知らせかを言う)。 */
export const SYNC_AI_MESSAGE_HEAD = 'AI ピア連携: ';

/** 名前空間の区切り(ワークスペースの `cid` には現れない字)。 */
const AI_NS = '::ai';

/**
 * 🔴 **AI 連携チャネルの保存の名前**。同期フォルダの記録(IndexedDB)・鍵の保管(認証情報・暗号化キー)・排他の名前は、
 * この字で引く ── 通常の `cid` と決して重ならない(通常の同期の接続・keyring・記録・認証情報・暗号化キーに触れない)。
 */
export function aiChannelStorageKey(cid: string): string {
  return `${cid}${AI_NS}`;
}

/** AI 連携の名前空間の字か。 */
export function isAiChannelStorageKey(key: string): boolean {
  return key.endsWith(AI_NS);
}

// ── 同じ置き場の判定 ──────────────────────────────────────────────

/** 比べる接続先(秘密でない物だけ)。 */
export type RemotePlace = { kind: 's3'; endpoint: string; bucket: string; prefix: string } | { kind: 'webdav'; url: string };

const normPrefix = (p: string): string => {
  const t = p.trim().replace(/^\/+/, '');
  return t === '' || t.endsWith('/') ? t : `${t}/`;
};

/** エンドポイントを比べる形(スキーム・ホストは小文字、末尾の / は落とす)。読めなければ字のまま。 */
function normEndpoint(e: string): string {
  const t = e.trim().replace(/\/+$/, '');
  try {
    const u = new URL(t);
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return t.toLowerCase();
  }
}

/** WebDAV の URL を比べる形(ホストは小文字、末尾は /)。 */
function normDavUrl(url: string): string {
  const t = url.trim();
  try {
    const u = new URL(t);
    const path = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;
    return `${u.protocol}//${u.host.toLowerCase()}${path}`;
  } catch {
    return t.endsWith('/') ? t : `${t}/`;
  }
}

/**
 * 🔴 **同じ置き場か**(通常の同期と AI 連携の衝突の判定)。
 * - S3 互換: エンドポイント・バケット・置き場(接頭辞)が同じなら同じ(リージョンは問わない)。⚠ 置き場が違えば別
 *   (一覧は置き場の直下だけ読む ── `delimiter=/`)。
 * - WebDAV: フォルダの URL が同じなら同じ。
 * - 種類が違えば別。
 */
export function sameRemotePlace(a: RemotePlace, b: RemotePlace): boolean {
  if (a.kind === 's3' && b.kind === 's3') {
    return normEndpoint(a.endpoint) === normEndpoint(b.endpoint) && a.bucket.trim() === b.bucket.trim() && normPrefix(a.prefix) === normPrefix(b.prefix);
  }
  if (a.kind === 'webdav' && b.kind === 'webdav') return normDavUrl(a.url) === normDavUrl(b.url);
  return false;
}

/** AI 連携の置き場を、通常の同期と同じ所にしようとしたときの断り。 */
export const SYNC_AI_SAME_PLACE_REFUSAL =
  'AI ピア連携の置き場は、端末間の同期と同じ場所にはできません(暗号化した同期の置き場に、平文の AI の差分が混ざるのを防ぎます)。別の置き場(S3 互換なら別の置き場の名前、WebDAV や同期フォルダなら別のフォルダ)を選んでください';
/** 同じ置き場かを確かめられなかったときの断り(🔴 fail-closed ── 確かめられないまま保存しない)。 */
export const SYNC_PLACE_CHECK_FAILED =
  '置き場が、端末間の同期と AI ピア連携で同じ場所でないかを確かめられませんでした(何も保存していません)。もう一度試してください';
/** 通常の同期の置き場を、AI 連携と同じ所にしようとしたときの断り。 */
export const SYNC_NORMAL_SAME_PLACE_REFUSAL =
  '端末間の同期の置き場は、AI ピア連携と同じ場所にはできません(AI ピア連携の平文の差分が、端末間の同期の置き場に混ざるのを防ぎます)。別の置き場を選ぶか、先に「AI 連携をやめる」を押してください';

// ── 確認方針 ──────────────────────────────────────────────

/**
 * 🔴 **AI 連携で届いた差分を、取り込む前に確認するか**(fail-safe)。名乗り(`peerKind`)が省略・`human` でも確認する。
 * 確認を省くのは、user がその相手に「確認を省く」(`review: false`)を明示したときだけ。
 */
export function aiChannelNeedsReview(pref: PeerPref | undefined): boolean {
  return pref?.review !== false;
}

// ── 共有範囲 ──────────────────────────────────────────────

/** AI 連携に載せるノートの範囲。`selected` = 選んだフォルダ・ノートだけ(既定・初期 0 件)/ `all` = すべてのノート。 */
export type AiShareMode = 'selected' | 'all';

export interface AiShareScope {
  readonly mode: AiShareMode;
  /** 直接選んだノート・フォルダ(フォルダは配下も含む)。 */
  readonly lids: readonly string[];
}

/** 既定(安全側): 選んだノートだけ・0 件。 */
export const DEFAULT_AI_SHARE_SCOPE: AiShareScope = { mode: 'selected', lids: [] };

/** 直接選べる数の上限(保存の字を際限なく伸ばさない)。 */
export const AI_SHARE_MAX = 2000;

/** 保存の字を読む。⚠ 壊れていたら既定(選んだ物だけ・0 件 = 何も書き出さない)── 読めないときに全件へ倒さない。 */
export function parseAiShareScope(raw: string | null): AiShareScope {
  if (raw === null || raw === '') return DEFAULT_AI_SHARE_SCOPE;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return DEFAULT_AI_SHARE_SCOPE;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return DEFAULT_AI_SHARE_SCOPE;
  const r = v as Record<string, unknown>;
  const mode: AiShareMode = r.mode === 'all' ? 'all' : 'selected';
  const lids = Array.isArray(r.lids) ? cleanLids(r.lids) : [];
  return { mode, lids };
}

function cleanLids(list: readonly unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    if (typeof x !== 'string' || x === '' || x.length > 200 || isReservedSyncLid(x) || seen.has(x)) continue;
    seen.add(x);
    out.push(x);
    if (out.length >= AI_SHARE_MAX) break;
  }
  return out;
}

export function serializeAiShareScope(s: AiShareScope): string {
  return JSON.stringify({ mode: s.mode, lids: cleanLids(s.lids) });
}

/** 範囲を変える(元は変えない)。`add` / `remove` は直接の選択の付け外し。 */
export function updateAiShareScope(s: AiShareScope, change: { mode?: AiShareMode; add?: readonly string[]; remove?: readonly string[]; clear?: boolean }): AiShareScope {
  const removed = new Set(change.remove ?? []);
  const base = change.clear === true ? [] : s.lids.filter((l) => !removed.has(l));
  return { mode: change.mode ?? s.mode, lids: cleanLids([...base, ...(change.add ?? [])]) };
}

/**
 * 🔴 **書き出し・取り込みに渡す範囲**(`SyncDeps.scope`)。`all` はコレクション全体、`selected` は関連を含めない選択同期
 * (選んだフォルダの配下と、置き場所を再現する親フォルダだけ ── 選んでいないノートを 1 つも出さない)。
 */
export function aiScopeOverride(s: AiShareScope): { mode: 'all' } | { mode: 'selective'; directLids: readonly string[]; related: 'off' } {
  return s.mode === 'all' ? { mode: 'all' } : { mode: 'selective', directLids: s.lids, related: 'off' };
}

/** 書き出す物が 1 つも無い(選んだ物だけ・0 件)か。⚠ この間は自分のファイルを置かない。 */
export function aiScopeEmpty(s: AiShareScope): boolean {
  return s.mode === 'selected' && s.lids.length === 0;
}

/** 範囲の要約(設定・LED の詳細)。 */
export function aiShareSummary(s: AiShareScope, liveCount?: number): string {
  if (s.mode === 'all') return '共有範囲: すべてのノート';
  if (s.lids.length === 0) return '共有範囲: まだ選んでいません(共有するノート・フォルダを選ぶと AI へ渡します。それまでは何も書き出しません)';
  const n = liveCount ?? s.lids.length;
  return `共有範囲: 選んだノート・フォルダ ${String(n)} 件(フォルダは中のノートも含みます)`;
}

/** 右クリックのメニューの材料(`EntryMenuContext.aiShare`)。⚠ AI 連携が切・「すべて」のとき・system 領域のノートは `{}`(出さない)。 */
export function aiShareMenuCtx(on: boolean, s: AiShareScope, lid: string): { aiShare?: boolean } {
  if (!on || s.mode !== 'selected' || isReservedSyncLid(lid)) return {};
  return { aiShare: s.lids.includes(lid) };
}
