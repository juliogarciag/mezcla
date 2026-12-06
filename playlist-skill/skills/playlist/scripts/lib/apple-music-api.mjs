/**
 * Requests to Apple's API with both tokens. This is the only place the Music User Token leaves
 * the machine from, and it leaves for `api.music.apple.com` only.
 */

export const API_URL = 'https://api.music.apple.com';
// Apple answers 429 to requests that come too fast. A request waits and is sent again this often.
const RETRY_LIMIT = 3;
const RETRY_DELAY_MILLISECONDS = 1000;
// A request Apple has not answered by then is given up, so no script hangs.
const TIMEOUT_MILLISECONDS = 30 * 1000;

/**
 * @typedef {object} AppleMusicSession
 * @property {string} developerToken
 * @property {string} userToken
 * @property {typeof fetch} fetchApple `fetch`, or a test's stand-in for Apple.
 * @property {number} [retryDelayMilliseconds] How long to wait after a 429. A test waits 0.
 */

/**
 * Why Apple Music could not be used. `key_refused`: Apple does not accept the developer token.
 * `session_ended`: Apple does not accept the sign-in. `unavailable`: anything else.
 */
export class AppleMusicError extends Error {
  /**
   * @param {'key_refused' | 'session_ended' | 'unavailable'} kind
   * @param {string} message
   */
  constructor(kind, message) {
    super(message);
    this.name = 'AppleMusicError';
    this.kind = kind;
  }
}

/**
 * The address of a path on Apple's API. Throws for any other address: the user token goes to
 * Apple and nowhere else, whatever a caller built.
 * @param {string} path
 */
function buildAppleUrl(path) {
  const url = new URL(path, API_URL);
  if (url.origin !== API_URL) {
    throw new Error(`Refused to send Apple Music tokens to ${url.origin}`);
  }
  return url;
}

/**
 * One request, answered as Apple answered it, whatever the status.
 * @param {AppleMusicSession} session
 * @param {URL} url An address from buildAppleUrl.
 * @param {RequestInit} init
 * @returns {Promise<Response>}
 */
function fetchAppleMusic(session, url, init) {
  return session.fetchApple(url, {
    ...init,
    // A redirect would carry the user token to wherever it points: none is followed.
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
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
 * with an error or, to a read, with nothing. A `body` is sent as JSON with a POST, and null is
 * the answer of a write Apple answers with nothing. With `isMissingAllowed`, a 404 is an answer,
 * null, and not a failure: a read answers null for a 404 only.
 * @param {AppleMusicSession} session
 * @param {string} path
 * @param {{ body?: unknown, isMissingAllowed?: boolean }} options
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
  const url = buildAppleUrl(path);
  const name = `${hasBody ? 'POST' : 'GET'} ${url.pathname}`;
  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetchAppleMusic(session, url, init);
    } catch {
      throw new AppleMusicError('unavailable', buildUnreachableMessage(name, hasBody));
    }
    if (response.status === 401) {
      throw new AppleMusicError(
        'key_refused',
        'Apple does not accept the developer token (status 401): check the Team ID, the Key ID and the key in the config folder. check.mjs says more.',
      );
    }
    if (response.status === 403) {
      // Which request and what Apple said: a 403 to a write alone is not a sign-in that ended.
      const errors = await readAppleErrors(response);
      const errorText = errors === '' ? '' : `: ${errors}`;
      throw new AppleMusicError(
        'session_ended',
        `Apple Music refused the stored sign-in (status 403 to ${name}${errorText}). Run connect.mjs to sign in again; a save refused once has gone through on the next try, so try that first. If it keeps happening, the Apple ID may have no Apple Music subscription, or Sync Library may be off.`,
      );
    }
    const isMissing = response.status === 404 && options.isMissingAllowed === true;
    if (isMissing) {
      return null;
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
      // Apple has answered a write with an error of its own after doing it.
      const isWriteInDoubt = hasBody && response.status >= 500;
      const doubtText = isWriteInDoubt
        ? '. It may have been done all the same: look in the Music app before trying again.'
        : '';
      throw new AppleMusicError(
        'unavailable',
        `Apple Music answered ${response.status} to ${name}${errorText}${doubtText}`,
      );
    }
    let text;
    try {
      text = await response.text();
    } catch {
      throw new AppleMusicError('unavailable', buildUnreachableMessage(name, hasBody));
    }
    // A success with nothing in it, which Apple gives to some writes. To a read it is no answer:
    // taken for one, it would be read as a list with nothing on it.
    const isEmpty = text.trim() === '' || text.trim() === 'null';
    const isEmptyRead = isEmpty && !hasBody;
    if (isEmptyRead) {
      throw new AppleMusicError('unavailable', `Apple Music gave an empty answer to ${name}.`);
    }
    if (isEmpty) {
      return null;
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new AppleMusicError(
        'unavailable',
        `Apple Music gave an answer to ${name} that is not JSON.`,
      );
    }
  }
}

/**
 * @param {string} name
 * @param {boolean} isWrite
 */
function buildUnreachableMessage(name, isWrite) {
  if (isWrite) {
    // The request may have arrived and only its answer been lost.
    return `Apple Music did not answer ${name}. It may have been done all the same: look in the Music app before trying again.`;
  }
  return `Apple Music could not be reached (${name}).`;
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
