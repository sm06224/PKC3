/** @vitest-environment node */
/**
 * 🔴 **同期の設定を別の端末へ渡す(#2146 段 1)── 暗号の往復・拒否・合言葉**(純粋な核を node の WebCrypto で通す)。
 *
 * 守る主張:
 * 1. 往復(S3 だけ / E2E のパスフレーズも同梱)で中身に戻る(字・ファイルの両方の形)
 * 2. 🔴 出力(字・ファイル)に秘密(シークレット・アクセスキー・パスフレーズ・合言葉)が平文で出ない
 * 3. 合言葉違い・改ざん(暗号文・塩・IV・回数)・不正な形は落ちる。失敗の字に秘密を混ぜない
 * 4. 合言葉は 32 字の字種・5 × 4 字・100 bit。偏りなく作られ、区切り・大文字小文字・空白を問わず読める
 */
import { webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { E2ECrypto } from '../../../src/features/sync/e2e-crypto';
import { b64urlDecode, b64urlEncode } from '../../../src/features/sync/b64url';
import {
  PASSCODE_ALPHABET,
  PASSCODE_BITS,
  SYNC_SETUP_TEXT_PREFIX,
  SyncTransferError,
  canonicalPasscode,
  generatePasscode,
  openSyncSetup,
  openSyncSetupText,
  packageToFileText,
  packageToText,
  parsePayload,
  parseSyncSetupText,
  sealSyncSetup,
  type SyncSetupPackage,
  type SyncSetupPayload,
} from '../../../src/features/sync/sync-transfer';
import { PBKDF2_ITERATIONS } from '../../../src/features/sync/keyring';

const c: E2ECrypto = { subtle: webcrypto.subtle as SubtleCrypto, random: (n) => webcrypto.getRandomValues(new Uint8Array(n)) };

const SECRET = 'wJalrXUtnFEMI-K7MDENG-bPxRfiCYEXAMPLEKEY';
const ACCESS = 'AKIAIOSFODNN7EXAMPLE';
const PASS = 'わたしの長いパスフレーズ correct horse';
const S3_ONLY: SyncSetupPayload = {
  s3: { endpoint: 'https://acc.r2.cloudflarestorage.com', bucket: 'my-notes', region: 'auto', prefix: 'pkc3/', accessKeyId: ACCESS, secretAccessKey: SECRET },
};
const WITH_E2E: SyncSetupPayload = { ...S3_ONLY, s3: { ...S3_ONLY.s3, encrypt: true }, e2ePassphrase: PASS };

async function codeOf(e: Promise<unknown>): Promise<string> {
  try {
    await e;
  } catch (err) {
    expect(err).toBeInstanceOf(SyncTransferError);
    const m = (err as Error).message;
    // 🔴 失敗の字に秘密を混ぜない
    for (const s of [SECRET, ACCESS, PASS]) expect(m).not.toContain(s);
    return (err as SyncTransferError).code;
  }
  return 'resolved';
}

const flip = (s: string, i = 5): string => {
  const b = b64urlDecode(s) as Uint8Array;
  b[i] = (b[i] as number) ^ 1;
  return b64urlEncode(b);
};

describe('sync-transfer: 往復', () => {
  it('S3 だけ: 字・ファイルのどちらの形でも中身に戻る', async () => {
    const code = generatePasscode(c);
    const p = await sealSyncSetup(c, S3_ONLY, code);
    expect(p).toMatchObject({ v: 1, kind: 'pkc3-sync-setup', alg: 'PBKDF2-SHA256+AES-GCM', iter: PBKDF2_ITERATIONS });
    expect(await openSyncSetupText(c, packageToText(p), code)).toEqual(S3_ONLY);
    expect(await openSyncSetupText(c, packageToFileText(p), code)).toEqual(S3_ONLY);
  }, 30_000);

  it('E2E のパスフレーズも同梱: 中身に戻る', async () => {
    const code = generatePasscode(c);
    const p = await sealSyncSetup(c, WITH_E2E, code);
    const got = await openSyncSetup(c, parseSyncSetupText(packageToText(p)), code);
    expect(got).toEqual(WITH_E2E);
    expect(got.e2ePassphrase).toBe(PASS);
  }, 30_000);

  it('合言葉は区切り・大文字小文字・空白を問わない(iPhone の先頭大文字化・コピーの空白)', async () => {
    const code = generatePasscode(c);
    const p = await sealSyncSetup(c, S3_ONLY, code);
    const typed = ` ${code.toLowerCase().replace(/-/g, ' ')}\n`;
    expect(await openSyncSetup(c, p, typed)).toEqual(S3_ONLY);
  }, 30_000);

  it('メッセージに貼られた字(前後の文・途中の改行)からも読む', async () => {
    const code = generatePasscode(c);
    const t = packageToText(await sealSyncSetup(c, S3_ONLY, code));
    const mid = Math.floor(t.length / 2);
    const pasted = `これを貼ってね\n${t.slice(0, mid)}\n${t.slice(mid)}\n以上`;
    expect(await openSyncSetupText(c, pasted, code)).toEqual(S3_ONLY);
  }, 30_000);

  it('🔴 出力に秘密が平文で出ない(字・ファイル・base64 を開いた JSON のどれにも)', async () => {
    const code = generatePasscode(c);
    const p = await sealSyncSetup(c, WITH_E2E, code);
    const text = packageToText(p);
    const file = packageToFileText(p);
    const inner = new TextDecoder().decode(b64urlDecode(text.slice(SYNC_SETUP_TEXT_PREFIX.length)) as Uint8Array);
    for (const out of [text, file, inner, JSON.stringify(p)]) {
      for (const s of [SECRET, ACCESS, PASS, code, canonicalPasscode(code), 'my-notes', 'cloudflarestorage']) expect(out).not.toContain(s);
    }
    expect(Object.keys(p).sort()).toEqual(['alg', 'ct', 'iter', 'iv', 'kind', 'salt', 'v']);
  }, 30_000);

  it('同じ中身・同じ合言葉でも回ごとに塩と IV が変わる', async () => {
    const a = await sealSyncSetup(c, S3_ONLY, 'ABCD-EFGH-JKLM');
    const b = await sealSyncSetup(c, S3_ONLY, 'ABCD-EFGH-JKLM');
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
  }, 30_000);
});

describe('sync-transfer: 拒否', () => {
  let pkg: SyncSetupPackage;
  const code = 'ABCD-EFGH-JKLM-NPQR-STUV';
  it('準備', async () => {
    pkg = await sealSyncSetup(c, WITH_E2E, code);
  }, 30_000);

  it('合言葉違いは wrong-passcode', async () => {
    expect(await codeOf(openSyncSetup(c, pkg, 'ABCD-EFGH-JKLM-NPQR-STUW'))).toBe('wrong-passcode');
    expect(await codeOf(openSyncSetup(c, pkg, ''))).toBe('wrong-passcode');
  }, 30_000);

  it('改ざん(暗号文・塩・IV・回数)は落ちる', async () => {
    expect(await codeOf(openSyncSetup(c, { ...pkg, ct: flip(pkg.ct) }, code))).toBe('wrong-passcode');
    expect(await codeOf(openSyncSetup(c, { ...pkg, salt: flip(pkg.salt) }, code))).toBe('wrong-passcode');
    expect(await codeOf(openSyncSetup(c, { ...pkg, iv: flip(pkg.iv, 2) }, code))).toBe('wrong-passcode');
    // 回数を上げた物は(認証データに回数が入っているので)正しい合言葉でも落ちる
    expect(await codeOf(openSyncSetup(c, { ...pkg, iter: PBKDF2_ITERATIONS + 1 }, code))).toBe('wrong-passcode');
  }, 60_000);

  it('回数が下限未満・形が違う・壊れた字は format', async () => {
    expect(await codeOf(openSyncSetup(c, { ...pkg, iter: 1000 }, code))).toBe('format');
    for (const bad of [
      '',
      'hello',
      '{"v":1}',
      '{not json',
      `${SYNC_SETUP_TEXT_PREFIX}!!!`,
      `${SYNC_SETUP_TEXT_PREFIX}${b64urlEncode(new TextEncoder().encode('{"v":2}'))}`,
      JSON.stringify({ ...pkg, kind: 'other' }),
      JSON.stringify({ ...pkg, alg: 'AES-CBC' }),
      JSON.stringify({ ...pkg, salt: 'AAAA' }),
      'x'.repeat(70_000),
    ]) {
      expect(await codeOf(openSyncSetupText(c, bad, code))).toBe('format');
    }
  }, 30_000);

  it('中身の形が違う物(暗号は正しい)は content', async () => {
    // 形の正しくない中身を、正しい鍵で包んだ物を直接作る(sealSyncSetup は形を確かめるので通らない)
    const salt = c.random(16);
    const iv = c.random(12);
    const base = await c.subtle.importKey('raw', new TextEncoder().encode(canonicalPasscode(code)), 'PBKDF2', false, ['deriveKey']);
    const key = await c.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const ct = new Uint8Array(
      await c.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`pkc3-sync-setup:v1:${String(PBKDF2_ITERATIONS)}`) },
        key,
        new TextEncoder().encode('{"s3":{"endpoint":1}}'),
      ),
    );
    const bad: SyncSetupPackage = { ...pkg, salt: b64urlEncode(salt), iv: b64urlEncode(iv), ct: b64urlEncode(ct) };
    expect(await codeOf(openSyncSetup(c, bad, code))).toBe('content');
  }, 30_000);

  it('短すぎる合言葉では作らない・形の悪い中身は作らない', async () => {
    expect(await codeOf(sealSyncSetup(c, S3_ONLY, 'abc-12'))).toBe('weak-passcode');
    expect(await codeOf(sealSyncSetup(c, { s3: { ...S3_ONLY.s3, secretAccessKey: '' } }, code))).toBe('content');
  });

  it('parsePayload は要る鍵だけを取り出し、型の違う物は断る', () => {
    expect(parsePayload({ ...S3_ONLY, extra: 1, s3: { ...S3_ONLY.s3, junk: 'x' } })).toEqual(S3_ONLY);
    expect(parsePayload({ s3: { ...S3_ONLY.s3, encrypt: 'yes' } })).toBeNull();
    expect(parsePayload({ ...S3_ONLY, e2ePassphrase: '' })).toBeNull();
    expect(parsePayload(null)).toBeNull();
  });
});

describe('sync-transfer: 合言葉', () => {
  it('形は XXXX-XXXX-XXXX-XXXX-XXXX、字は読み間違えにくい 32 字、100 bit', () => {
    expect(PASSCODE_ALPHABET).toHaveLength(32);
    expect(new Set(PASSCODE_ALPHABET).size).toBe(32);
    for (const ch of 'IO01') expect(PASSCODE_ALPHABET).not.toContain(ch);
    expect(PASSCODE_BITS).toBeGreaterThanOrEqual(100);
    for (let i = 0; i < 200; i += 1) {
      const p = generatePasscode(c);
      expect(p).toMatch(/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){4}$/);
      expect(canonicalPasscode(p)).toHaveLength(20);
    }
  });

  it('乱数の口から作る(決まった乱数なら決まった字)・使った乱数は 0 で潰す', () => {
    let seen: Uint8Array | null = null;
    const fixed = {
      random: (n: number): Uint8Array<ArrayBuffer> => {
        const b = new Uint8Array(n).map((_, i) => i);
        seen = b;
        return b;
      },
    };
    expect(generatePasscode(fixed)).toBe('ABCD-EFGH-JKLM-NPQR-STUV');
    expect([...(seen as unknown as Uint8Array)].every((x) => x === 0)).toBe(true);
  });

  it('偏りがない(字ごとの出現が期待値の ±40% に収まる)', () => {
    const counts = new Map<string, number>();
    const N = 400;
    for (let i = 0; i < N; i += 1) for (const ch of canonicalPasscode(generatePasscode(c))) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    const expected = (N * 20) / 32;
    expect(counts.size).toBe(32);
    for (const n of counts.values()) {
      expect(n).toBeGreaterThan(expected * 0.6);
      expect(n).toBeLessThan(expected * 1.4);
    }
  });

  it('正規形は空白・各種ハイフンを除き大文字にそろえる', () => {
    expect(canonicalPasscode(' abcd–efgh ‐ jklm\n')).toBe('ABCDEFGHJKLM');
    expect(canonicalPasscode('ＡＢＣＤ－ＥＦＧＨ')).toBe('ABCDEFGH');
  });
});

describe('🔴 sync-transfer: WebDAV(#2146 段 2)', () => {
  const DAV_PW = 'ダヴ-PASSWORD-canary-55';
  const DAV: SyncSetupPayload = { webdav: { url: 'https://cloud.example.com/remote.php/dav/files/me/pkc3/', username: 'me', password: DAV_PW, encrypt: true }, e2ePassphrase: PASS };

  it('往復(字・ファイル)/ 出力にパスワード・パスフレーズの平文が無い', async () => {
    const code = generatePasscode(c);
    const p = await sealSyncSetup(c, DAV, code);
    expect(await openSyncSetupText(c, packageToText(p), code)).toEqual(DAV);
    expect(await openSyncSetupText(c, packageToFileText(p), code.toLowerCase())).toEqual(DAV);
    const inner = new TextDecoder().decode(b64urlDecode(packageToText(p).slice(SYNC_SETUP_TEXT_PREFIX.length))!);
    for (const out of [packageToText(p), packageToFileText(p), inner]) for (const s of [DAV_PW, PASS, 'canary', 'cloud.example.com']) expect(out).not.toContain(s);
  });

  it('🔴 段 1 の S3 の包みはそのまま開ける(後方互換)/ s3 と webdav の両方・どちらも無い包みは断る', async () => {
    const code = generatePasscode(c);
    expect(await openSyncSetup(c, await sealSyncSetup(c, S3_ONLY, code), code)).toEqual(S3_ONLY);
    expect(parsePayload({ s3: S3_ONLY.s3, webdav: DAV.webdav })).toBeNull();
    expect(parsePayload({ e2ePassphrase: PASS })).toBeNull();
    expect(parsePayload({ webdav: { url: 'https://x/', username: 'u' } })).toBeNull();
    expect(parsePayload({ webdav: { url: 'https://x/', username: 'u', password: '' } })).toBeNull();
    expect(parsePayload({ webdav: { url: 'https://x/', username: 'u', password: 'p', encrypt: 'yes' } })).toBeNull();
    expect(parsePayload({ webdav: { url: 'https://x/', username: 'u', password: 'p', extra: 1 } })).toEqual({ webdav: { url: 'https://x/', username: 'u', password: 'p' } });
    expect(await codeOf(sealSyncSetup(c, { s3: S3_ONLY.s3, webdav: DAV.webdav } as never, code))).toBe('content');
  });
});
