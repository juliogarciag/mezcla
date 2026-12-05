/**
 * Requests to Apple's API with both tokens. This is the only place the Music User Token leaves
 * the machine from, and it leaves for `api.music.apple.com` only.
 */

export const API_URL = 'https://api.music.apple.com';
// Apple answers 429 to requests that come too fast. A request waits and is sent again this often.
const RETRY_LIMIT = 3;
const RETRY_DELAY_MILLISECONDS = 1000;

/**
 * @typedef {object} AppleMusicSession
 * @property {string} developerToken
 * @property {string} userToken
 * @property {typeof fetch} fetchApple `fetch`, or a test's stand-in for Apple.
 * @property {number} [retryDelayMilliseconds] How long to wait after a 429. A test waits 0.
 */

/**
 * Why Apple Music could not be used. `session_ended`: Apple no longer accepts the sign-in.
 * `unavailable`: anything else.
 */
export class AppleMusicError extends Error {
  /**
   * @param {'session_ended' | 'unavailable'} kind
   * @param {string} message
   */
  constructor(kind, message) {
    super(message);
    this.name = 'AppleMusicError';
    this.kind = kind;
  }
}

/**
 * One request, answered as Apple answered it, whatever the status.
 * @param {AppleMusicSession} session
 * @param {string} path A path on Apple's API, with its query.
 * @param {RequestInit} init
 * @returns {Promise<Response>}
 */
export async function fetchAppleMusic(session, path, init = {}) {
  const url = new URL(path, API_URL);
  // The user token goes to Apple and nowhere else, whatever address a caller built.
  if (url.origin !== API_URL) {
    throw new Error(`Refused to send Apple Music tokens to ${url.origin}`);
  }
  return session.fetchApple(url, {
    ...init,
    headers: {
      ...init.headers,
      Authorization: `Bearer ${session.developerToken}`,
      'Music-User-Token': session.userToken,
    },
  });
}

/**
 * A request whose answer is wanted as JSON: sent again when Apple says it came too fast, and
 * failed with an AppleMusicError when Apple refuses the sign-in, cannot be reached or answers
 * with an error. A `body` is sent as JSON with a POST.
 * @param {AppleMusicSession} session
 * @param {string} path
 * @param {{ body?: unknown }} options
 * @returns {Promise<any>}
 */
export async function requestAppleMusic(session, path, options = {}) {
  const hasBody = options.body !== undefined;
  const init = hasBody
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options.body),
      }
    : {};
  const name = `${hasBody ? 'POST' : 'GET'} ${path.split('?')[0]}`;
  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetchAppleMusic(session, path, init);
    } catch {
      throw new AppleMusicError('unavailable', `Apple Music could not be reached (${name}).`);
    }
    const isRefused = response.status === 401 || response.status === 403;
    if (isRefused) {
      throw new AppleMusicError(
        'session_ended',
        'Apple Music no longer accepts the stored sign-in. Run connect.mjs to sign in again.',
      );
    }
    const shouldRetry = response.status === 429 && attempt < RETRY_LIMIT;
    if (shouldRetry) {
      const delay = session.retryDelayMilliseconds ?? RETRY_DELAY_MILLISECONDS;
      await new Promise((resolve) => setTimeout(resolve, delay * (attempt + 1)));
      continue;
    }
    if (!response.ok) {
      const errors = await readAppleErrors(response);
      const errorText = errors === '' ? '' : `: ${errors}`;
      throw new AppleMusicError(
        'unavailable',
        `Apple Music answered ${response.status} to ${name}${errorText}`,
      );
    }
    try {
      return await response.json();
    } catch {
      // A success with nothing in it, which Apple gives to some writes.
      return null;
    }
  }
}

/**
 * What Apple said went wrong, from the body of an answer that is not a success: its errors'
 * titles and details, which hold no token.
 * @param {Response} response
 */
export async function readAppleErrors(response) {
  let body;
  try {
    body = await response.json();
  } catch {
    return '';
  }
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  return errors
    .map((error) => [error?.code, error?.title, error?.detail].filter(isFilledText).join(' / '))
    .join('; ');
}

/**
 * The id of the first resource in an answer from Apple's API, or null.
 * @param {any} body
 * @returns {string | null}
 */
export function readFirstId(body) {
  const id = body?.data?.[0]?.id;
  return typeof id === 'string' ? id : null;
}

/**
 * The storefront of the signed-in user: the country whose catalog their library takes songs from.
 * @param {AppleMusicSession} session
 */
export async function fetchStorefront(session) {
  const storefront = readFirstId(await requestAppleMusic(session, '/v1/me/storefront'));
  if (storefront === null) {
    throw new AppleMusicError('unavailable', 'Apple Music did not say which country you are in.');
  }
  return storefront;
}

/** @param {unknown} value */
function isFilledText(value) {
  return typeof value === 'string' && value !== '';
}
