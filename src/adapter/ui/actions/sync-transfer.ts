/**
 * 🔴 **同期の設定の引き継ぎ**(#2146 段 1)── 設定の「他の端末へ設定を渡す…」/「他の端末から引き継ぐ…」の続き。
 *
 * - 渡す: 接続中の保管先の接続先と認証情報を開き → 合言葉を自動で作り → 窓の中で暗号化して、ファイル(共有シート / ダウンロード)か字で渡す。
 * - 受け取る: 暗号文と合言葉で開き → (オフなら)「端末間の同期」をオンにし → 接続の確認・認証情報を暗号化して保存・暗号化キーを開く・最初の同期まで。
 * 🔴 秘密(認証情報・パスフレーズ・合言葉)は**この操作の間のメモリにだけ**在る ── 画面・設定・メッセージ・console に出さない。
 *   メッセージに残すのは結果の字だけ(字は `SyncFolder` / `sync-transfer.ts` が秘密を混ぜずに作る)。
 */
import type { E2ECrypto } from '@features/sync/e2e-crypto';
import {
  SYNC_SETUP_FILE_NAME,
  SYNC_SETUP_MIME,
  SyncTransferError,
  generatePasscode,
  openSyncSetupText,
  packageToFileText,
  packageToText,
  sealSyncSetup,
  setupEncrypts,
  type SyncSetupPayload,
  type SyncSetupTarget,
} from '@features/sync/sync-transfer';
import type { ShareOutcome } from '@adapter/platform/share-file';
import { giveSyncSetupInApp, takeSyncSetupInApp } from '../render/app-dialog';

export interface SyncTransferDeps {
  readonly crypto: E2ECrypto;
  /** 接続中の保管先の接続先と認証情報(接続していなければ理由)。 */
  remoteSetup(): Promise<SyncSetupTarget | { problem: string }>;
  /** 受け取った設定で接続する(`SyncFolder.adoptRemoteSetup`)。 */
  adopt(p: SyncSetupPayload): Promise<{ ok: boolean; text: string }>;
  /** 「端末間の同期」をオンにする(オンなら何もしない)。オンになったか。 */
  ensureEnabled(): Promise<boolean>;
  copy(text: string, done: string): void;
  /** ファイルを渡す(共有シート / ダウンロード)。⚠ 押した操作の中で呼ぶ。 */
  deliver(name: string, blob: Blob): Promise<ShareOutcome>;
  /** 共有シートで渡せる端末か(ボタンの字を変える)。 */
  canShare(file: File): boolean;
  say(text: string): void;
  fail(text: string): void;
}

const fileBlob = (text: string): Blob => new Blob([text], { type: SYNC_SETUP_MIME });

/** 共有シート / ダウンロードの結果の字。 */
export function deliverText(how: ShareOutcome): string {
  if (how === 'shared') return '暗号文のファイルを共有しました。受け取る端末で「他の端末から引き継ぐ」を押してください';
  if (how === 'cancelled') return '共有をやめました(もう一度押すと渡せます)';
  return `暗号文のファイル(${SYNC_SETUP_FILE_NAME})を保存しました。AirDrop・iCloud Drive などで受け取る端末へ渡してください`;
}

/** 🔴 **他の端末へ設定を渡す**。 */
export async function runGiveSyncSetup(host: HTMLElement, d: SyncTransferDeps): Promise<void> {
  const got = await d.remoteSetup();
  if ('problem' in got) {
    d.fail(`設定を渡せません: ${got.problem}`);
    return;
  }
  let target: SyncSetupTarget | null = got;
  const passcode = generatePasscode(d.crypto);
  const shareable = d.canShare(new File([fileBlob('{}')], SYNC_SETUP_FILE_NAME, { type: SYNC_SETUP_MIME }));
  try {
    await giveSyncSetupInApp(host, {
      passcode,
      e2e: setupEncrypts(got),
      fileLabel: shareable ? 'ファイルを共有' : 'ファイルを保存',
      seal: async (pass) => {
        if (target === null) throw new Error('ダイアログを閉じたあとです');
        const p = await sealSyncSetup(d.crypto, { ...target, ...(pass === null ? {} : { e2ePassphrase: pass }) }, passcode);
        return { text: packageToText(p), fileText: packageToFileText(p) };
      },
      copy: (text, done) => d.copy(text, done),
      saveFile: async (fileText) => deliverText(await d.deliver(SYNC_SETUP_FILE_NAME, fileBlob(fileText))),
    });
  } finally {
    // 🔴 認証情報を手放す(窓を閉じたら、もう包まない)
    target = null;
  }
}

/**
 * 🔴 **他の端末から引き継ぐ**。開けなかった(合言葉違い・壊れた字)・接続できなかったときは窓を閉じずに理由を出す。
 * @returns 引き継いだか
 */
export async function runTakeSyncSetup(host: HTMLElement, d: SyncTransferDeps): Promise<boolean> {
  let done = false;
  await takeSyncSetupInApp(host, {
    adopt: async (raw, passcode) => {
      let payload: SyncSetupPayload;
      try {
        payload = await openSyncSetupText(d.crypto, raw, passcode);
      } catch (e) {
        return { ok: false, text: e instanceof SyncTransferError ? e.message : '引き継ぎの字を開けませんでした' };
      }
      if (!(await d.ensureEnabled())) return { ok: false, text: '設定の「端末間の同期」をオンにできませんでした' };
      const r = await d.adopt(payload);
      if (r.ok) {
        done = true;
        d.say(r.text);
      }
      return r;
    },
  });
  return done;
}
