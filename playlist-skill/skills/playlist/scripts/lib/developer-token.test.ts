import { describe, expect, it } from 'vitest';

import { buildDeveloperToken } from './developer-token.mjs';

describe('buildDeveloperToken', () => {
  it('signs a JWT that the key pair verifies, with the claims Apple reads', async () => {
    const keyPair = await generateKeyPair();
    const timestamp = Date.UTC(2026, 11, 4);

    const token = await buildDeveloperToken({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      privateKey: await buildPem(keyPair.privateKey),
      timestamp,
    });

    const [header, claims, signature] = token.split('.') as [string, string, string];
    expect(readJson(header)).toEqual({ alg: 'ES256', kid: 'KEY1234567', typ: 'JWT' });
    // No `origin` claim: a script sends no Origin header.
    expect(readJson(claims)).toEqual({
      iss: 'TEAM123456',
      iat: timestamp / 1000,
      exp: timestamp / 1000 + 60 * 60,
    });
    const isVerified = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      keyPair.publicKey,
      Buffer.from(signature, 'base64url'),
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(isVerified).toBe(true);
  });

  it('refuses a key that is not P-256 PKCS#8, in a message that holds nothing of it', async () => {
    const privateKey =
      '-----BEGIN PRIVATE KEY-----\nbm90IGEga2V5IGF0IGFsbA==\n-----END PRIVATE KEY-----';

    const failure = await buildDeveloperToken({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      privateKey,
      timestamp: Date.now(),
    }).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('not a MusicKit key');
    expect((failure as Error).message).not.toContain('bm90IGEga2V5');
  });
});

// ---- Helpers ----

// A throwaway key of the kind Apple issues, made for the test and held nowhere.
function generateKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
}

async function buildPem(privateKey: CryptoKey): Promise<string> {
  const base64 = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
  const lines = base64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`;
}

function readJson(part: string): unknown {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}
