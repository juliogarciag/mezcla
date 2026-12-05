/**
 * Apple Music developer tokens: what a request shows Apple to be made as the user's own app
 * (https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens). A token
 * is a JWT signed with the MusicKit private key, here with WebCrypto, on the user's machine.
 */

/**
 * How long a token lasts. Apple allows up to six months; a token is signed for each run of a
 * script and held nowhere, so an hour covers the longest one, the sign-in page left open.
 */
const DEVELOPER_TOKEN_LIFETIME_SECONDS = 60 * 60;

/**
 * Throws when the private key is not one Apple issues: a PKCS#8 PEM of a P-256 key. The token
 * carries no `origin` claim: scripts send no `Origin` header, and the sign-in page is local.
 * @param {{ teamId: string, keyId: string, privateKey: string, timestamp: number }} options
 *   `privateKey` is the PEM text; `timestamp` is now, in milliseconds since the epoch.
 * @returns {Promise<string>}
 */
export async function buildDeveloperToken(options) {
  const issuedAt = Math.floor(options.timestamp / 1000);
  const header = { alg: 'ES256', kid: options.keyId, typ: 'JWT' };
  const claims = {
    iss: options.teamId,
    iat: issuedAt,
    exp: issuedAt + DEVELOPER_TOKEN_LIFETIME_SECONDS,
  };
  const signedText = `${encodeJson(header)}.${encodeJson(claims)}`;
  // WebCrypto signs ECDSA in the form a JWT carries: the two numbers, 32 bytes each.
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    await loadSigningKey(options.privateKey),
    new TextEncoder().encode(signedText),
  );
  return `${signedText}.${Buffer.from(signature).toString('base64url')}`;
}

/** @param {string} privateKey */
async function loadSigningKey(privateKey) {
  const base64 = privateKey.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s/g, '');
  try {
    return await crypto.subtle.importKey(
      'pkcs8',
      Buffer.from(base64, 'base64'),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
  } catch {
    // The reason is dropped with the error: nothing about the key goes into a message.
    throw new Error(
      'The private key file is not a MusicKit key: Apple gives a PKCS#8 P-256 key in the .p8 file.',
    );
  }
}

/** @param {unknown} value */
function encodeJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
