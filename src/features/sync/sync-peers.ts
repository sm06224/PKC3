/**
 * 🔴 **同期の相手(ピア)の識別と確認方針**(#2119 セクション C-1)。
 *
 * - 相手は端末 id で識別する。表示名(user が付けた名前)・相手が名乗った種類(`peerKind`)と名前(`peerLabel`)・
 *   「取り込む前に毎回確認する」(`review`)を、この端末の設定として軽く持つ(`pkc3.sync-peers`、localStorage。
 *   ⚠ 端末ごとの設定 = 設定ファイルでは運ばない。`DB_SCHEMA_VERSION` は変えない)。
 * - 🔴 **AI の相手は既定で「毎回確認する」**。一度 AI と名乗った端末は、後のファイルが名乗りを省いても AI のまま扱う
 *   (名乗りを外すだけで確認を抜けられないようにする)。
 * - 判定(確認が要るか・何と呼ぶか)はここ 1 か所。取り込みの核・同期フォルダ・設定画面は同じ関数を呼ぶ。
 *
 * ⚠ pure module。保存は adapter の `SyncPeerStore`。
 */
import { isDeviceId } from './sync-state';

export const SYNC_PEERS_KEY = 'pkc3.sync-peers';

/** 相手の種類。`human` = 人が使う端末 / `ai` = AI(CLI・エージェント)が書く差分。 */
export type PeerKind = 'human' | 'ai';

export interface PeerPref {
  /** user が付けた表示名(例: 「自分の iPhone」)。 */
  name?: string;
  /** 取り込む前に毎回確認するか。省略 = 既定(AI なら確認する・それ以外はしない)。 */
  review?: boolean;
  /** 相手が名乗った種類(`ai` は一度名乗ったら戻さない)。 */
  kind?: PeerKind;
  /** 相手が名乗った名前(例: `Claude CLI`)。 */
  label?: string;
  /** 最後に差分を読んだ日時(ISO)。 */
  seenAt?: string;
}

export type PeerPrefs = Record<string, PeerPref>;

/** 表示名・名乗りの上限(字数)。 */
export const PEER_NAME_MAX = 40;
/** 制御文字・方向制御文字(表示をすり替える字)。 */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;

/** 表示名を安全な 1 行にする(制御文字を除き、前後の空白を落とし、上限で切る)。空なら `''`。 */
export function cleanPeerName(raw: string): string {
  return [...cleanLine(raw)].slice(0, PEER_NAME_MAX).join('');
}

/** 字を安全な 1 行にする(長さは切らない)。改行・タブは空白へ(語をつなげない)、それ以外の制御文字は除く。 */
export function cleanLine(raw: string): string {
  return raw.replace(/[\t\n\r\v\f]/gu, ' ').replace(UNSAFE_CHARS, '').replace(/\s+/gu, ' ').trim();
}

/** 名乗り(`peerLabel`)として受け付ける字か(差分ファイルの読み取りで使う。⚠ 直さずに断る)。 */
export function isValidPeerLabel(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  if (v.trim() === '' || [...v].length > PEER_NAME_MAX) return false;
  return !new RegExp(UNSAFE_CHARS.source, 'u').test(v);
}

export function isPeerKind(v: unknown): v is PeerKind {
  return v === 'human' || v === 'ai';
}

/** 保存の字を読む。⚠ 壊れた行・端末 id でない鍵は捨てる(全体を捨てない)。 */
export function parsePeerPrefs(raw: string | null): PeerPrefs {
  const out: PeerPrefs = Object.create(null) as PeerPrefs;
  if (raw === null || raw === '') return out;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return out;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out;
  for (const [dev, p] of Object.entries(v as Record<string, unknown>)) {
    if (!isDeviceId(dev) || typeof p !== 'object' || p === null || Array.isArray(p)) continue;
    const r = p as Record<string, unknown>;
    const pref: PeerPref = {};
    if (typeof r.name === 'string' && cleanPeerName(r.name) !== '') pref.name = cleanPeerName(r.name);
    if (typeof r.review === 'boolean') pref.review = r.review;
    if (isPeerKind(r.kind)) pref.kind = r.kind;
    if (isValidPeerLabel(r.label)) pref.label = r.label;
    if (typeof r.seenAt === 'string' && r.seenAt.length <= 40) pref.seenAt = r.seenAt;
    out[dev] = pref;
  }
  return out;
}

export function serializePeerPrefs(prefs: PeerPrefs): string {
  return JSON.stringify(prefs);
}

/** 実際に使う種類。⚠ 一度 `ai` と名乗った端末は、いまのファイルが名乗らなくても `ai`。 */
export function effectivePeerKind(pref: PeerPref | undefined, announced?: PeerKind): PeerKind | undefined {
  if (pref?.kind === 'ai' || announced === 'ai') return 'ai';
  return announced ?? pref?.kind;
}

/** 🔴 **取り込む前に人の確認が要るか**(1 か所)。user の指定が先、無ければ AI のときだけ確認する。 */
export function peerNeedsReview(pref: PeerPref | undefined, announced?: PeerKind): boolean {
  if (pref?.review !== undefined) return pref.review;
  return effectivePeerKind(pref, announced) === 'ai';
}

/**
 * 相手の呼び名(画面・確認・メッセージで同じ字)。
 * 🔴 **名乗り(`peerLabel`)は相手の自己申告**(#2160 統合論点)── user が付けた表示名(`pref.name`)が無く、名乗りの名前を出すときは
 *   「自己申告」と端末 ID の先頭 8 字を添える(例: `AI ピア「Claude CLI」(自己申告・端末 abcd1234)`)。表示名を付けた相手には添えない。
 */
export function peerDisplayName(device: string, pref: PeerPref | undefined, announced?: { kind?: PeerKind; label?: string }): string {
  const short = device.slice(0, 8);
  const kind = effectivePeerKind(pref, announced?.kind);
  const own = pref?.name;
  const declared = announced?.label ?? pref?.label;
  const head = kind === 'ai' ? 'AI ピア' : '';
  if (own !== undefined) return `${head}「${own}」(${short})`;
  if (declared !== undefined) return `${head}「${declared}」(${PEER_SELF_DECLARED}・端末 ${short})`;
  return kind === 'ai' ? `AI ピア(${short})` : `相手の端末(${short})`;
}

/** 名乗りの名前に添える字(相手が自分で名乗った名前で、この端末が確かめた物ではない)。 */
export const PEER_SELF_DECLARED = '自己申告';

/** 差分を読んだことを記録する(名乗りを写す。`ai` は戻さない)。戻り = 新しい設定(元は変えない)。 */
export function notePeerSeen(prefs: PeerPrefs, device: string, seen: { kind?: PeerKind; label?: string; at?: string }): PeerPrefs {
  if (!isDeviceId(device)) return prefs;
  const cur = prefs[device] ?? {};
  const kind = effectivePeerKind(cur, seen.kind);
  const next: PeerPref = {
    ...cur,
    ...(kind === undefined ? {} : { kind }),
    ...(seen.label !== undefined && isValidPeerLabel(seen.label) ? { label: seen.label } : {}),
    ...(seen.at === undefined ? {} : { seenAt: seen.at }),
  };
  const out = Object.assign(Object.create(null) as PeerPrefs, prefs);
  out[device] = next;
  return out;
}

/** 表示名・確認方針を変える。`name: ''` = 名前を外す / `review: null` = 既定へ戻す。 */
export function updatePeerPref(prefs: PeerPrefs, device: string, change: { name?: string; review?: boolean | null }): PeerPrefs {
  if (!isDeviceId(device)) return prefs;
  const cur: PeerPref = { ...(prefs[device] ?? {}) };
  if (change.name !== undefined) {
    const n = cleanPeerName(change.name);
    if (n === '') delete cur.name;
    else cur.name = n;
  }
  if (change.review === null) delete cur.review;
  else if (change.review !== undefined) cur.review = change.review;
  const out = Object.assign(Object.create(null) as PeerPrefs, prefs);
  out[device] = cur;
  return out;
}
