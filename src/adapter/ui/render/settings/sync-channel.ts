/**
 * 🔴 **同期の系統(通常 / AI ピア連携)の画面の名前**(#2160 段 2)。
 *
 * 同期フォルダ・WebDAV・S3 互換・暗号化・内訳の欄は、通常の同期と AI ピア連携が**同じ組み立て**を使う。系統ごとに違うのは
 * 欄の名前(`data-pkc-region`)と、押したボタンがどちらの実体へ届くか(`data-pkc-sync-channel`)だけ。
 * - 通常: 名前はそのまま(`settings-sync-s3` / `sync-e2e` / `sync-visibility`)── 既存の画面・test は変わらない。
 * - AI: `sync-` の直後に `ai-` を挟む(`settings-sync-ai-s3` / `sync-ai-e2e` / `sync-ai-visibility`)── 同じ名前が 2 つ並ばない。
 * ⚠ 押した物がどちらの系統かは、いちばん近い `data-pkc-sync-channel` で決める(`binder.ts` の `syncChannelOf`)。
 */
export type SyncChannel = 'normal' | 'ai';

/** 押した物の系統を決める属性(AI ピア連携の節・LED・ポップオーバーに付く)。 */
export const SYNC_CHANNEL_ATTR = 'data-pkc-sync-channel';

/** 系統ごとの欄の名前。 */
export function syncRegionName(base: string, channel: SyncChannel = 'normal'): string {
  if (channel === 'normal') return base;
  return base.replace(/^(settings-)?sync-/, (m) => `${m}ai-`);
}

/** 欄の名前が、どちらの系統の物でも当たる選び方(`[data-pkc-region="a"], [data-pkc-region="b"]`)。 */
export function anyChannelRegion(base: string): string {
  return `[data-pkc-region="${base}"], [data-pkc-region="${syncRegionName(base, 'ai')}"]`;
}

/** 押した物の系統(いちばん近い `data-pkc-sync-channel`。無ければ通常)。 */
export function syncChannelOf(target: Element): SyncChannel {
  return target.closest(`[${SYNC_CHANNEL_ATTR}]`)?.getAttribute(SYNC_CHANNEL_ATTR) === 'ai' ? 'ai' : 'normal';
}

/** 欄を組むときの系統の違い(省略 = 通常の同期)。 */
export interface SyncChannelUi {
  readonly channel?: SyncChannel;
  /** 設定がオフの間の状態の字。 */
  readonly offText?: string;
  /** 欄の下の注記(省略 = 通常の同期の注記)。 */
  readonly notes?: readonly string[];
}

export const SYNC_NORMAL_OFF_TEXT = '設定の「端末間の同期」をオンにすると使えます';
