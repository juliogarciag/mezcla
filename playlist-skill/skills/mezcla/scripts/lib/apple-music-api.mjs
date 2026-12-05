/**
 * Requests to Apple's API with both tokens. This is the only place the Music User Token leaves
 * the machine from, and it leaves for `api.music.apple.com` only.
 */

const API_URL = 'https://api.music.apple.com';

/**
 * @typedef {object} AppleMusicSession
 * @property {string} developerToken
 * @property {string} userToken
 * @property {typeof fetch} fetchApple `fetch`, or a test's stand-in for Apple.
 */

/**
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
    .map((error) => [error?.code, error?.title, error?.detail].filter(isText).join(' / '))
    .join('; ');
}

/**
 * The id of the first resource in an answer from Apple's API, or null.
 * @param {unknown} body
 * @returns {string | null}
 */
export function readFirstId(body) {
  const id = body?.data?.[0]?.id;
  return typeof id === 'string' ? id : null;
}

/** @param {unknown} value */
function isText(value) {
  return typeof value === 'string' && value !== '';
}
