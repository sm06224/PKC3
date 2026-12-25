/**
 * 🔴 **端末間の同期の見え方**(#2151)── 通常画面の状態の 1 行・保管先のサイズと内訳・直近の同期の記録。
 *
 * - 状態の 1 行(`formatSyncStatusLine`)は、メッセージの「いまの状態」に出る。正常時も「最終同期 HH:MM」・確認待ちの件数を出し、
 *   設定を開かなくても「最後にいつ同期したか」「確認待ちがあるか」が分かるようにする。
 * - 保管先のサイズと内訳(`formatSyncBreakdown`)は、R2 の無料枠(10 GB)などの消費感覚をつかむための 1 行。
 *   ⚠ 分からない内訳は作らずに省く(推測の数字を出さない)。
 * - 直近の同期の記録(`pushSyncHistory` など)は端末ローカルに最大 `SYNC_HISTORY_MAX` 件だけ持つ(`pkc3.sync-history`)。
 *   🔴 **秘密を入れない**: 記録するのは時刻・種類・件数・バイト数と、決まった短い言葉だけ。エラーの字(URL・認証情報を含みうる)は入れない。
 *   読み込むときも URL らしい字と制御文字を落とす(壊れた・書き換えられた保存値でも落ちない)。
 *
 * ⚠ pure module。保存は adapter の `SyncHistoryStore`、計測は `SyncFolder`。
 */
import { humanBytes } from '../human-bytes';
import { asKindTally, kindPhrase, type KindTally } from '../entry-kind-count';

/** 状態の 1 行(パスフレーズ待ち)。`SyncFolder` の `SYNC_E2E_*_STATUS` の正本。 */
export const SYNC_E2E_LOCKED_STATUS_TEXT = 'パスフレーズを入れると同期を再開します';
export const SYNC_E2E_SETUP_STATUS_TEXT = 'パスフレーズを決めると同期を始めます';

/** 端末ローカルの保存キー(localStorage。設定ファイルでは運ばない)。 */
export const SYNC_HISTORY_KEY = 'pkc3.sync-history';
/** 直近の同期の記録の上限(件)。 */
export const SYNC_HISTORY_MAX = 20;
/** 記録の短い言葉の上限(字数)。 */
export const SYNC_HISTORY_NOTE_MAX = 80;

/**
 * バイト数を読みやすい 1 表現にする。🔴 形は `humanBytes`(#454 の唯一の正本: `512 B` / `12.0 KB` / `1.4 MB` / `1.2 GB`)に任せる
 * ── 同期の画面だけ別の形にしない。ここが足すのは負数・非有限値・端数の扱い(`0 B`・整数へ丸める)だけ。
 */
export function formatSyncBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return humanBytes(0);
  return humanBytes(Math.round(bytes));
}

export type SyncStatusPhase = 'unsupported' | 'off' | 'none' | 'permission' | 'idle' | 'running' | 'stopped';

export interface SyncStatusInput {
  readonly phase: SyncStatusPhase;
  /** 接続先(同期フォルダ / 保管先)を選んであるか。 */
  readonly connected: boolean;
  /** パスフレーズを入れる(決める)まで止まっているか。 */
  readonly needsPassphrase: boolean;
  /** 置き場に暗号化キーの束がまだ無いか(「決める」と「入れる」の言い分け)。 */
  readonly keyringMissing: boolean;
  /** 確認が要るので取り込んでいない相手の数。 */
  readonly pending: number;
  /** 直近の同期の時刻(`HH:MM`)。 */
  readonly lastAt: string | null;
}

export const SYNC_STATUS_RUNNING = '端末間の同期をしています…';
export const SYNC_STATUS_STOPPED = '端末間の同期が止まっています';
export const SYNC_STATUS_WAITING = '端末間の同期: 待機中';

/**
 * 🔴 **「いまの状態」の 1 行**(メッセージのボタンの説明と簡易履歴)。判断はここ 1 か所。
 * 未接続・オフ・非対応は空(出さない)。正常時は確認待ち → 最終同期の時刻 → 待機中の順で 1 つ。
 */
export function formatSyncStatusLine(input: SyncStatusInput): string {
  // 🔴 接続先が無ければ何も言わない(未接続・オフ・非対応)
  if (!input.connected) return '';
  if (input.phase === 'running') return SYNC_STATUS_RUNNING;
  if (input.needsPassphrase) return input.keyringMissing ? SYNC_E2E_SETUP_STATUS_TEXT : SYNC_E2E_LOCKED_STATUS_TEXT;
  if (input.phase === 'permission' || input.phase === 'stopped') return SYNC_STATUS_STOPPED;
  if (input.phase !== 'idle') return '';
  if (input.pending > 0) return `端末間の同期: 確認待ち ${String(input.pending)} 件`;
  if (input.lastAt !== null) return `端末間の同期 ${input.lastAt}`;
  return SYNC_STATUS_WAITING;
}

/** この端末が保管先に置いているファイルの中身(直近に書き出したとき)。 */
export interface SyncOwnStats {
  /** ファイルの大きさ(バイト)。 */
  bytes: number;
  notes: number;
  /** 🔴 `notes` の種類ごとの内訳(#2339)。省略 = 分からない(ノートだけの数として言う)。 */
  kinds?: KindTally;
  assets: number;
  /** 同梱した添付の合計(バイト)。 */
  assetBytes: number;
  /** 全件(`true`)か、差分(`false`)か。 */
  complete: boolean;
  encrypted: boolean;
  /** 選択同期(選んだノートだけ)か。 */
  selective: boolean;
  /** 🔴 同期に含める添付の上限(#2152)を超えたので、実体を入れず目録だけ運んだ添付の数と合計。省略 = 0。 */
  skippedAssets?: number;
  skippedAssetBytes?: number;
  /**
   * 🔴 保管先の共有添付(`pkc3-blob-*`。#2152 段 2)へ外して参照だけ運んだ添付の数と合計(差分ファイルの大きさには入らない)。省略 = 0。
   */
  sharedAssets?: number;
  sharedAssetBytes?: number;
}

/** 🔴 保管先の一覧で見えた共有添付(`pkc3-blob-*`。#2152 段 2)の数と合計。 */
export interface SyncSharedBlobStats {
  count: number;
  bytes: number;
}

/** 🔴 相手が上限で省いていて、この端末にまだ無い添付(#2152)。 */
export interface SyncAwaitingAssets {
  count: number;
  bytes: number;
}

/** 保管先に見えている相手のファイル。 */
export interface SyncRemoteFileStat {
  /** 相手の端末 id。 */
  device: string;
  bytes: number;
  encrypted: boolean;
  /** 確認待ちで取り込んでいないか。 */
  pending: boolean;
}

/**
 * 🔴 **保管先のサイズと内訳の 1 行**。例:
 * `保管先の合計 1.8 MB(この端末 920 KB: ノート 42 件・添付 3 件 860 KB / 相手 1 台 880 KB)`
 * ⚠ 分からない物は省く。何も分からなければ `null`(行を出さない)。
 * @param ownBytes `own` が分からない(この起動で書き出していない)ときに、保管先の一覧で見えた自分のファイルの大きさ
 */
export function formatSyncBreakdown(
  own: SyncOwnStats | null,
  remotes: readonly SyncRemoteFileStat[],
  totalBytes: number | null,
  ownBytes: number | null = null,
  awaiting: SyncAwaitingAssets | null = null,
  shared: SyncSharedBlobStats | null = null,
): string | null {
  const parts: string[] = [];
  if (own !== null) {
    // 🔑 添付の中身(ファイル)の数は「添付のファイル」── 行の数の「添付」(下の `kindPhrase`)と呼び分ける(#2339)
    const assets = own.assets > 0 ? `添付のファイル ${String(own.assets)} 件 ${formatSyncBytes(own.assetBytes)}` : '添付のファイル 0 件';
    const scope = [own.complete ? '全件' : '差分', ...(own.selective ? ['選択同期'] : []), ...(own.encrypted ? ['暗号化'] : [])].join('・');
    const skipped = (own.skippedAssets ?? 0) > 0 ? `・上限超え省略 ${String(own.skippedAssets)} 件 ${formatSyncBytes(own.skippedAssetBytes ?? 0)}` : '';
    const sharedRef = (own.sharedAssets ?? 0) > 0 ? `・共有添付を参照 ${String(own.sharedAssets)} 件 ${formatSyncBytes(own.sharedAssetBytes ?? 0)}` : '';
    // 🔴 種類ごとに言う(#2339)── フォルダや添付の行を「ノート」と数えない
    parts.push(`この端末 ${formatSyncBytes(own.bytes)}: ${kindPhrase(own.kinds ?? asKindTally(own.notes))}・${assets}${skipped}${sharedRef}(${scope})`);
  } else if (ownBytes !== null && ownBytes > 0) parts.push(`この端末 ${formatSyncBytes(ownBytes)}`);
  if (remotes.length > 0) {
    const sum = remotes.reduce((a, r) => a + (Number.isFinite(r.bytes) && r.bytes > 0 ? r.bytes : 0), 0);
    const waiting = remotes.filter((r) => r.pending).length;
    parts.push(`相手 ${String(remotes.length)} 台 ${formatSyncBytes(sum)}${waiting > 0 ? `(確認待ち ${String(waiting)} 台)` : ''}`);
  }
  // 🔴 保管先の共有添付(#2152 段 2)── 端末をまたいで 1 度だけ置いた大きな添付。0 件なら出さない
  if (shared !== null && shared.count > 0) parts.push(`共有添付 ${String(shared.count)} 件 ${formatSyncBytes(shared.bytes)}`);
  // 🔴 相手が上限で省いた添付のうち、まだ取り込んでいない物(#2152)── 直送パックで受け取る合図
  if (awaiting !== null && awaiting.count > 0) parts.push(`未取得の大型添付 ${String(awaiting.count)} 件 ${formatSyncBytes(awaiting.bytes)}`);
  if (totalBytes === null || !Number.isFinite(totalBytes) || totalBytes < 0) return parts.length === 0 ? null : parts.join(' / ');
  return parts.length === 0 ? `保管先の合計 ${formatSyncBytes(totalBytes)}` : `保管先の合計 ${formatSyncBytes(totalBytes)}(${parts.join(' / ')})`;
}

/** 直近の同期の 1 件。🔴 秘密(URL・認証情報・パスフレーズ・エラーの字)を入れない。 */
export interface SyncHistoryEntry {
  /** いつ(ISO 8601)。 */
  at: string;
  kind: 'folder' | 's3' | 'webdav';
  /** 手で押した回か(`false` = 自動の回)。 */
  manual: boolean;
  ok: boolean;
  imported: number;
  conflicts: number;
  /** 確認待ちで取り込まなかった相手の数。 */
  pending: number;
  /** 書き出した大きさ(`null` = 書き出していない)。 */
  wroteBytes: number | null;
  /** 決まった短い言葉(失敗の種類など)。 */
  note?: string;
}

// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;
/** URL らしい字(クエリに署名・鍵が入りうる)。 */
const URL_LIKE = /[a-z][a-z0-9+.-]*:\/\/\S*/giu;

/** 記録の短い言葉を掃除する(制御文字・URL を落とし、上限で切る)。空なら `undefined`。 */
export function cleanSyncHistoryNote(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const t = raw.replace(/[\t\n\r\v\f]/gu, ' ').replace(UNSAFE_CHARS, '').replace(URL_LIKE, '').replace(/\s+/gu, ' ').trim();
  if (t === '') return undefined;
  return [...t].slice(0, SYNC_HISTORY_NOTE_MAX).join('');
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** 1 件を確かめて形を揃える(壊れていれば `null`)。 */
function cleanEntry(raw: unknown): SyncHistoryEntry | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.at !== 'string' || !Number.isFinite(Date.parse(r.at))) return null;
  const kind = r.kind === 'folder' || r.kind === 's3' || r.kind === 'webdav' ? r.kind : null;
  if (kind === null) return null;
  const wrote = typeof r.wroteBytes === 'number' && Number.isFinite(r.wroteBytes) && r.wroteBytes >= 0 ? Math.floor(r.wroteBytes) : null;
  const note = cleanSyncHistoryNote(r.note);
  return {
    at: new Date(Date.parse(r.at)).toISOString(),
    kind,
    manual: r.manual === true,
    ok: r.ok === true,
    imported: count(r.imported),
    conflicts: count(r.conflicts),
    pending: count(r.pending),
    wroteBytes: wrote,
    ...(note === undefined ? {} : { note }),
  };
}

/** 保存値を読む(新しい順。壊れた JSON・壊れた行は捨てる。上限で切る)。 */
export function parseSyncHistory(raw: string | null | undefined): SyncHistoryEntry[] {
  if (typeof raw !== 'string' || raw === '') return [];
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(v)) return [];
  const out: SyncHistoryEntry[] = [];
  for (const x of v) {
    const e = cleanEntry(x);
    if (e !== null) out.push(e);
    if (out.length >= SYNC_HISTORY_MAX) break;
  }
  return out;
}

export function serializeSyncHistory(list: readonly SyncHistoryEntry[]): string {
  return JSON.stringify(list.slice(0, SYNC_HISTORY_MAX).map(cleanEntry).filter((e): e is SyncHistoryEntry => e !== null));
}

/** 先頭(新しい側)に 1 件足して、上限で切る。壊れた 1 件は足さない。 */
export function pushSyncHistory(list: readonly SyncHistoryEntry[], entry: SyncHistoryEntry): SyncHistoryEntry[] {
  const e = cleanEntry(entry);
  const rest = list.map(cleanEntry).filter((x): x is SyncHistoryEntry => x !== null);
  return (e === null ? rest : [e, ...rest]).slice(0, SYNC_HISTORY_MAX);
}

const KIND_NAME: Record<SyncHistoryEntry['kind'], string> = { folder: '同期フォルダ', s3: 'S3 互換', webdav: 'WebDAV' };
const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 記録の 1 行(設定の「直近の同期」)。例: `12-02 09:14 自動 S3 互換: 取り込み 3 件 / 書き出し 920 KB` */
export function formatSyncHistoryLine(e: SyncHistoryEntry): string {
  const d = new Date(e.at);
  const when = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const head = `${when} ${e.manual ? '手動' : '自動'} ${KIND_NAME[e.kind]}`;
  if (!e.ok && e.imported === 0 && e.wroteBytes === null) return `${head}: 失敗${e.note === undefined ? '' : `(${e.note})`}`;
  const parts = [`取り込み ${String(e.imported)} 件`];
  if (e.conflicts > 0) parts.push(`競合 ${String(e.conflicts)} 件`);
  if (e.pending > 0) parts.push(`確認待ち ${String(e.pending)} 台`);
  parts.push(e.wroteBytes === null ? '書き出しなし' : `書き出し ${formatSyncBytes(e.wroteBytes)}`);
  return `${head}: ${parts.join(' / ')}${e.ok ? '' : ' / 一部失敗'}${e.note === undefined ? '' : `(${e.note})`}`;
}

/**
 * 🔴 **常時見える同期の LED**(#2160 段 1)の 5 段階。`off` = 消灯(オフ・未接続・非対応)。
 * ⚠ 段 2(AI ピアの連携の分離)で 2 つ並べるときも、この型と `syncIndicatorState` をそのまま系統ごとに使う。
 */
export type SyncIndicatorTone = 'ok' | 'running' | 'pending' | 'error' | 'off';

export interface SyncIndicatorView {
  readonly tone: SyncIndicatorTone;
  /** 状態の短い言葉(例: `正常(最終同期 14:20)` / `確認待ち 1 件` / `停止中(パスフレーズ待ち)`)。 */
  readonly label: string;
  /** 件数のバッジの字(確認待ちのときだけ。それ以外は空)。 */
  readonly badge: string;
  /** 読み上げ名と `title`(例: `端末間の同期: 確認待ち 1 件`)。🔴 色だけで状態を伝えない ── 必ず言葉を持つ。 */
  readonly srText: string;
}

/** LED の読み上げ名の頭(系統の名前)。段 2 で AI の系統を足すときは、ここを引数で替える。 */
export const SYNC_INDICATOR_SUBJECT = '端末間の同期';

/**
 * 🔴 **LED の状態を 1 か所で決める**(#2160 段 1)。入力は「いまの状態」の 1 行(`formatSyncStatusLine`)と同じ `SyncStatusInput`。
 * 優先順位: 消灯(未接続・オフ・非対応)→ 同期中 → 止まっている(パスフレーズ待ち・許可切れ・停止)→ 確認待ち → 正常。
 * ⚠ 未接続でも `phase` が `idle` 等になることは無いが、接続先が無いなら何を言っても嘘になるので先に消灯にする。
 */
export function syncIndicatorState(input: SyncStatusInput, subject: string = SYNC_INDICATOR_SUBJECT): SyncIndicatorView {
  const make = (tone: SyncIndicatorTone, label: string, badge = ''): SyncIndicatorView => ({
    tone,
    label,
    badge,
    srText: `${subject}: ${label}`,
  });
  if (!input.connected || input.phase === 'off' || input.phase === 'none' || input.phase === 'unsupported') {
    return make('off', input.phase === 'unsupported' ? 'オフ(このブラウザでは使えません)' : 'オフ');
  }
  if (input.phase === 'running') return make('running', '同期中');
  if (input.needsPassphrase) return make('error', input.keyringMissing ? '停止中(パスフレーズの設定待ち)' : '停止中(パスフレーズ待ち)');
  if (input.phase === 'permission') return make('error', '停止中(フォルダの許可待ち)');
  if (input.phase === 'stopped') return make('error', '停止中');
  if (input.pending > 0) {
    const n = input.pending > 99 ? '99+' : String(input.pending);
    return make('pending', `確認待ち ${String(input.pending)} 件`, n);
  }
  return make('ok', input.lastAt !== null ? `正常(最終同期 ${input.lastAt})` : '正常(待機中)');
}
