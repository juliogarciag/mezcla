/**
 * Apple Music developer tokens: what a browser shows Apple to make requests as this app
 * (https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens). A token
 * is a JWT signed with the owner's MusicKit private key, here with the platform's WebCrypto.
 */

/** The owner's MusicKit key, from the Worker's secrets. */
export interface AppleMusicKey {
  /** The 10-character Team ID of the owner's Apple developer account. */
  teamId: string;
  /** The 10-character identifier of the MusicKit key. */
  keyId: string;
  /** The key itself: the PKCS#8 PEM text of the .p8 file Apple gave the owner. */
  privateKey: string;
}

export interface DeveloperToken {
  token: string;
  /** When the token stops working, in milliseconds since the epoch. */
  expiresAt: number;
}

/**
 * How long a token lasts. Apple allows up to six months; anyone can ask this app for a token, so
 * one lasts an hour, which covers building and saving a playlist, and the browser asks for
 * another when it needs one.
 */
const DEVELOPER_TOKEN_LIFETIME_SECONDS = 60 * 60;

interface DeveloperTokenOptions {
  key: AppleMusicKey;
  /**
   * The one web origin the token works from: Apple accepts it only on requests whose `Origin`
   * header is this, so another site's pages cannot use a token they fetched here.
   */
  origin: string;
  /** Now, in milliseconds since the epoch. */
  timestamp: number;
}

/** Throws when the private key is not one Apple issues: a PKCS#8 PEM of a P-256 key. */
export async function buildDeveloperToken(options: DeveloperTokenOptions): Promise<DeveloperToken> {
  const issuedAt = Math.floor(options.timestamp / 1000);
  const expiresAt = issuedAt + DEVELOPER_TOKEN_LIFETIME_SECONDS;
  const header = { alg: 'ES256', kid: options.key.keyId, typ: 'JWT' };
  const claims = {
    iss: options.key.teamId,
    iat: issuedAt,
    exp: expiresAt,
    origin: [options.origin],
  };
  const signedText = `${encodeJson(header)}.${encodeJson(claims)}`;
  // WebCrypto signs ECDSA in the form a JWT carries: the two numbers, 32 bytes each.
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    await loadSigningKey(options.key),
    new TextEncoder().encode(signedText),
  );
  return {
    token: `${signedText}.${encodeBase64Url(new Uint8Array(signature))}`,
    expiresAt: expiresAt * 1000,
  };
}

// Importing a key costs more than signing with it, and the key is the same for every request.
const signingKeys = new WeakMap<AppleMusicKey, Promise<CryptoKey>>();

function loadSigningKey(key: AppleMusicKey): Promise<CryptoKey> {
  let signingKey = signingKeys.get(key);
  if (signingKey === undefined) {
    signingKey = crypto.subtle.importKey(
      'pkcs8',
      readPemBytes(key.privateKey),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
    signingKeys.set(key, signingKey);
  }
  return signingKey;
}

/**
 * The bytes inside a PEM text. A secret is often stored on one line, with `\n` written out where
 * the file had line breaks, so those are dropped with the real ones.
 */
function readPemBytes(pem: string): Uint8Array<ArrayBuffer> {
  const base64 = pem
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '')
    .replace(/\\n/g, '')
    .replace(/\s/g, '');
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

function encodeJson(value: unknown): string {
  return encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function encodeBase64Url(bytes: Uint8Array): string {
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
