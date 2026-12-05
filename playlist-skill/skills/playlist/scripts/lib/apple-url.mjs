/**
 * Which addresses the skill hands on as Apple's. A song's preview clip, its artwork and its page
 * come from Apple's catalog as text, and that text ends up as a link in the conversation and as
 * `src` and `href` in the preview page: only an `https` address on one of Apple's hosts goes
 * through, whoever wrote it.
 */

// Apple Music's pages and clips are on apple.com (music.apple.com, audio-ssl.itunes.apple.com),
// its artwork on mzstatic.com (is1-ssl.mzstatic.com).
const APPLE_DOMAINS = ['apple.com', 'mzstatic.com'];
const URL_MAX_LENGTH = 2000;
const ARTWORK_SIZE = 200;

/**
 * What a content security policy lists to allow the hosts `findAppleUrl` lets through.
 */
export const APPLE_SOURCES = APPLE_DOMAINS.flatMap((domain) => [
  `https://${domain}`,
  `https://*.${domain}`,
]).join(' ');

/**
 * The address as the URL parser spells it, when it is `https` on one of Apple's hosts with no
 * port and no credentials; `null` for anything else.
 * @param {unknown} value
 * @returns {string | null}
 */
export function findAppleUrl(value) {
  const isCandidate = typeof value === 'string' && value.length <= URL_MAX_LENGTH;
  if (!isCandidate) {
    return null;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const hasCredentials = url.username !== '' || url.password !== '';
  const isPlainHttps = url.protocol === 'https:' && url.port === '' && !hasCredentials;
  const isApple = isPlainHttps && isAppleHost(url.hostname);
  return isApple ? url.href : null;
}

/**
 * The address of a song's artwork as a square image. Apple gives a template, with `{w}`, `{h}`
 * and sometimes `{f}` where the size and the format go.
 * @param {unknown} template
 * @returns {string | null}
 */
export function findArtworkUrl(template) {
  if (typeof template !== 'string') {
    return null;
  }
  const address = template
    .replaceAll('{w}', String(ARTWORK_SIZE))
    .replaceAll('{h}', String(ARTWORK_SIZE))
    .replaceAll('{f}', 'jpg');
  return findAppleUrl(address);
}

/** @param {string} hostname */
function isAppleHost(hostname) {
  return APPLE_DOMAINS.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}
