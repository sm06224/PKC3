/** @vitest-environment happy-dom */
/**
 * 🔴 **同期の設定の引き継ぎの窓**(#2146 段 1)── 渡す窓と受け取る窓を、本物の暗号(node の WebCrypto)で往復させる。
 *
 * 守る主張:
 * 1. 渡す: 合言葉を見せ、暗号化が済むまでファイル・コピーを押せない。済んだら暗号文(`pkc3-setup:v1:`)をコピーでき、ファイルを渡せる
 * 2. 「パスフレーズも一緒に渡す」を入れると、パスフレーズ入りの暗号文に作り直す(空の間は押せない)
 * 3. 🔴 窓を閉じたら合言葉・パスフレーズ・暗号文を DOM に残さない
 * 4. 受け取る: 合言葉違いは窓を閉じずに理由を出す(接続しない)/ 正しければ同期をオンにして接続し、窓を閉じる
 * 5. 接続していない端末では渡す窓を開かずに理由を言う
 */
import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runGiveSyncSetup, runTakeSyncSetup, deliverText, type SyncTransferDeps } from '../../src/adapter/ui/actions/sync-transfer';
import { giveSyncSetupInApp, resetAppDialogForTest } from '../../src/adapter/ui/render/app-dialog';
import { SYNC_SETUP_TEXT_PREFIX, SYNC_SETUP_WRONG_PASSCODE, openSyncSetupText, type SyncSetupPayload } from '../../src/features/sync/sync-transfer';
import type { E2ECrypto } from '../../src/features/sync/e2e-crypto';

const c: E2ECrypto = { subtle: webcrypto.subtle as SubtleCrypto, random: (n) => webcrypto.getRandomValues(new Uint8Array(n)) };
const SECRET = 'SEC-canary-9931';
const PASS = 'e2e-pass-canary';
const S3: SyncSetupPayload['s3'] = { endpoint: 'https://r2.example', bucket: 'b', region: 'auto', prefix: 'pkc3/', accessKeyId: 'AKID-canary', secretAccessKey: SECRET, encrypt: true };

afterEach(() => {
  resetAppDialogForTest();
  document.body.replaceChildren();
});

function deps(over: Partial<SyncTransferDeps> = {}) {
  const copies: Array<[string, string]> = [];
  const delivered: Array<{ name: string; text: Promise<string> }> = [];
  const says: string[] = [];
  const fails: string[] = [];
  const d: SyncTransferDeps = {
    crypto: c,
    remoteSetup: async () => ({ s3: S3 }),
    adopt: vi.fn(async () => ({ ok: true, text: '保管先に接続しました。同期を始めます' })),
    ensureEnabled: vi.fn(async () => true),
    copy: (t, done) => void copies.push([t, done]),
    deliver: async (name, blob) => {
      delivered.push({ name, text: blob.text() });
      return 'shared';
    },
    canShare: () => true,
    say: (t) => void says.push(t),
    fail: (t) => void fails.push(t),
    ...over,
  };
  return { d, copies, delivered, says, fails };
}

const q = <T extends HTMLElement>(f: string): T | null => document.querySelector<T>(`[data-pkc-field="${f}"]`);
async function until(cond: () => boolean, ms = 20_000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('待ちきれない');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('渡す窓', () => {
  it('🔴 暗号化が済むまで押せない → 暗号文をコピー・ファイルで渡せる / 閉じたら秘密を DOM に残さない', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const { d, copies, delivered } = deps();
    const done = runGiveSyncSetup(host, d);
    await until(() => q('sync-setup-passcode') !== null);
    const code = q('sync-setup-passcode')!.textContent ?? '';
    expect(code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){4}$/);
    expect(q<HTMLButtonElement>('sync-setup-copy')!.disabled, '暗号化の前は押せない').toBe(true);
    expect(q<HTMLButtonElement>('sync-setup-file')!.textContent).toBe('ファイルを共有');
    await until(() => q('sync-setup-status')?.textContent === '準備ができました');
    // 🔴 画面に秘密(認証情報)は出ていない
    expect(document.body.textContent).not.toContain(SECRET);
    q<HTMLButtonElement>('sync-setup-copy-passcode')!.click();
    q<HTMLButtonElement>('sync-setup-copy')!.click();
    expect(copies[0]).toEqual([code, '合言葉をコピーしました']);
    const text = copies[1]![0];
    expect(text.startsWith(SYNC_SETUP_TEXT_PREFIX)).toBe(true);
    expect(text).not.toContain(SECRET);
    expect(await openSyncSetupText(c, text, code)).toEqual({ s3: S3 });
    q<HTMLButtonElement>('sync-setup-file')!.click();
    await until(() => delivered.length === 1 && q('sync-setup-status')?.textContent === deliverText('shared'));
    expect(delivered[0]!.name).toBe('pkc3-sync.pkc3-sync-setup.json');
    expect(await openSyncSetupText(c, await delivered[0]!.text, code)).toEqual({ s3: S3 });
    // 閉じる
    q<HTMLButtonElement>('dialog-ok')!.click();
    await done;
    expect(document.body.textContent).not.toContain(code);
    expect(q('sync-setup-passcode')).toBeNull();
  }, 30_000);

  it('「パスフレーズも一緒に渡す」: 空の間は押せない → 入れたらパスフレーズ入りに作り直す', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const { d, copies } = deps();
    const done = runGiveSyncSetup(host, d);
    await until(() => q('sync-setup-status')?.textContent === '準備ができました');
    const code = q('sync-setup-passcode')!.textContent ?? '';
    const box = q<HTMLInputElement>('sync-setup-e2e')!;
    expect(q('sync-setup-e2e-wrap')!.hidden).toBe(true);
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(q('sync-setup-e2e-wrap')!.hidden).toBe(false);
    expect(q('sync-setup-e2e-caution')!.textContent).toContain('別の道で渡し');
    await until(() => q('sync-setup-status')?.textContent === 'パスフレーズを入れてください');
    expect(q<HTMLButtonElement>('sync-setup-copy')!.disabled).toBe(true);
    const pass = q<HTMLInputElement>('sync-setup-e2e-passphrase')!;
    expect(pass.getAttribute('autocapitalize')).toBe('off');
    pass.value = PASS;
    pass.dispatchEvent(new Event('input'));
    await until(() => q('sync-setup-status')?.textContent === '準備ができました(パスフレーズも入っています)');
    q<HTMLButtonElement>('sync-setup-copy')!.click();
    expect(await openSyncSetupText(c, copies[0]![0], code)).toEqual({ s3: S3, e2ePassphrase: PASS });
    q<HTMLButtonElement>('dialog-ok')!.click();
    await done;
    expect(pass.value, '閉じたらパスフレーズの欄を空にする').toBe('');
  }, 30_000);

  it('🔴 古い回の暗号化が後から返っても使わない(パスフレーズ入りの後に、無しの結果で上書きしない)', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const waits: Array<{ pass: string | null; done: (v: { text: string; fileText: string }) => void }> = [];
    const copies: string[] = [];
    const done = giveSyncSetupInApp(host, {
      passcode: 'ABCD-EFGH-JKLM-NPQR-STUV',
      e2e: true,
      fileLabel: 'ファイルを保存',
      seal: (pass) => new Promise((resolve) => void waits.push({ pass, done: resolve })),
      copy: (t) => void copies.push(t),
      saveFile: async () => '',
    });
    await until(() => waits.length === 1);
    const box = q<HTMLInputElement>('sync-setup-e2e')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    const pass = q<HTMLInputElement>('sync-setup-e2e-passphrase')!;
    pass.value = 'p';
    pass.dispatchEvent(new Event('input'));
    await until(() => waits.length === 2, 3000);
    expect(waits[1]!.pass).toBe('p');
    // 新しい回(パスフレーズ入り)が先に、古い回(無し)が後に返る
    waits[1]!.done({ text: 'NEW', fileText: 'NEW' });
    await until(() => q('sync-setup-status')?.textContent === '準備ができました(パスフレーズも入っています)');
    waits[0]!.done({ text: 'OLD', fileText: 'OLD' });
    await new Promise((r) => setTimeout(r, 0));
    q<HTMLButtonElement>('sync-setup-copy')!.click();
    expect(copies).toEqual(['NEW']);
    expect(q('sync-setup-status')!.textContent).toBe('準備ができました(パスフレーズも入っています)');
    q<HTMLButtonElement>('dialog-ok')!.click();
    await done;
  });

  it('暗号化しない接続ではパスフレーズの欄を出さない / 共有できない端末は「ファイルを保存」', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const { d } = deps({ remoteSetup: async () => ({ s3: { ...S3, encrypt: false } }), canShare: () => false });
    const done = runGiveSyncSetup(host, d);
    await until(() => q('sync-setup-passcode') !== null);
    expect(q('sync-setup-e2e')).toBeNull();
    expect(q('sync-setup-file')!.textContent).toBe('ファイルを保存');
    q<HTMLButtonElement>('dialog-ok')!.click();
    await done;
  });

  it('接続していない端末では窓を開かず、理由を言う', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const { d, fails } = deps({ remoteSetup: async () => ({ problem: 'この端末は S3 互換の保管先に接続していません' }) });
    await runGiveSyncSetup(host, d);
    expect(q('sync-setup-passcode')).toBeNull();
    expect(fails).toEqual(['設定を渡せません: この端末は S3 互換の保管先に接続していません']);
  });
});

describe('受け取る窓', () => {
  it('🔴 合言葉違いは閉じずに理由を出す(接続しない)→ 正しければ同期をオンにして接続し、閉じる', async () => {
    // 渡す側の暗号文を作っておく
    const { sealSyncSetup, packageToText, generatePasscode } = await import('../../src/features/sync/sync-transfer');
    const code = generatePasscode(c);
    const text = packageToText(await sealSyncSetup(c, { s3: S3, e2ePassphrase: PASS }, code));
    const host = document.createElement('div');
    document.body.append(host);
    const { d, says } = deps();
    const done = runTakeSyncSetup(host, d);
    await until(() => q('sync-setup-text') !== null);
    const area = q<HTMLTextAreaElement>('sync-setup-text')!;
    const input = q<HTMLInputElement>('sync-setup-passcode-input')!;
    const go = q<HTMLButtonElement>('sync-setup-adopt')!;
    expect(go.disabled, '空の間は押せない').toBe(true);
    for (const el of [area, input]) {
      expect(el.getAttribute('autocapitalize')).toBe('off');
      expect(el.getAttribute('autocorrect')).toBe('off');
      expect(el.getAttribute('spellcheck')).toBe('false');
    }
    area.value = `受け取ってください\n${text}`;
    area.dispatchEvent(new Event('input'));
    input.value = 'AAAA-AAAA-AAAA-AAAA-AAAA';
    input.dispatchEvent(new Event('input'));
    expect(go.disabled).toBe(false);
    go.click();
    await until(() => q('sync-setup-status')?.textContent === SYNC_SETUP_WRONG_PASSCODE);
    expect(q('sync-setup-status')!.getAttribute('data-pkc-state')).toBe('caution');
    expect(d.adopt).not.toHaveBeenCalled();
    expect(d.ensureEnabled).not.toHaveBeenCalled();
    // 打ち直す(iPhone の先頭大文字化の逆 ── 小文字で打っても通る)
    input.value = code.toLowerCase();
    input.dispatchEvent(new Event('input'));
    go.click();
    expect(await done).toBe(true);
    expect(d.ensureEnabled).toHaveBeenCalledTimes(1);
    expect(d.adopt).toHaveBeenCalledWith({ s3: S3, e2ePassphrase: PASS });
    expect(says).toEqual(['保管先に接続しました。同期を始めます']);
    // 🔴 閉じたら暗号文・合言葉を残さない
    expect(area.value).toBe('');
    expect(input.value).toBe('');
    expect(q('sync-setup-text')).toBeNull();
  }, 30_000);

  it('接続できなかったら閉じずに理由を出す / やめたら false', async () => {
    const { sealSyncSetup, packageToFileText } = await import('../../src/features/sync/sync-transfer');
    const fileText = packageToFileText(await sealSyncSetup(c, { s3: S3 }, 'ABCD-EFGH-JKLM'));
    const host = document.createElement('div');
    document.body.append(host);
    const { d } = deps({ adopt: vi.fn(async () => ({ ok: false, text: '保管先に接続できませんでした(理由はメッセージに残しました)' })) });
    const done = runTakeSyncSetup(host, d);
    await until(() => q('sync-setup-file-input') !== null);
    // ファイルを選ぶ(中身は貼り付けの欄へ読む)
    const fileInput = q<HTMLInputElement>('sync-setup-file-input')!;
    expect(fileInput.accept).toContain('.json');
    Object.defineProperty(fileInput, 'files', { value: [new File([fileText], 'pkc3-sync.pkc3-sync-setup.json', { type: 'application/json' })] });
    fileInput.dispatchEvent(new Event('change'));
    await until(() => q<HTMLTextAreaElement>('sync-setup-text')!.value === fileText);
    const input = q<HTMLInputElement>('sync-setup-passcode-input')!;
    input.value = 'abcd efgh jklm';
    input.dispatchEvent(new Event('input'));
    q<HTMLButtonElement>('sync-setup-adopt')!.click();
    await until(() => q('sync-setup-status')?.textContent === '保管先に接続できませんでした(理由はメッセージに残しました)');
    expect(d.adopt).toHaveBeenCalledWith({ s3: S3 });
    q<HTMLButtonElement>('dialog-cancel')!.click();
    expect(await done).toBe(false);
  }, 30_000);
});
