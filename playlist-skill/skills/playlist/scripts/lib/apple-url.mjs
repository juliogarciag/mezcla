/**
 * Which addresses the skill hands on as Apple's. A song's clip, its cover and its page come from
 * Apple's catalog as text, and that text ends up as a link in the conversation and as `src` and
 * `href` in the preview page. Each kind goes through only as `https`, with no port and no
 * credentials, on the hosts Apple serves that kind from, whoever wrote it.
 */

// As in Apple's reference: clips on audio-ssl.itunes.apple.com, covers on is1-ssl.mzstatic.com,
// a song's page on music.apple.com.
const CLIP_DOMAIN = 'itunes.apple.com';
const COVER_DOMAIN = 'mzstatic.com';
const SONG_HOST = 'music.apple.com';
const URL_MAX_LENGTH = 2000;
const ARTWORK_SIZE = 200;
// What would end a markdown link or a quoted attribute early. The URL parser leaves these as
// they are in some part of an address; written as escapes they mean the same to a server.
const UNSAFE_CHARACTER = /[()[\]<>'"`\\\s]/g;

/** What a content security policy lists to allow the hosts of clips, and of covers. */
export const CLIP_SOURCE = `https://*.${CLIP_DOMAIN}`;
export const COVER_SOURCE = `https://*.${COVER_DOMAIN}`;

/**
 * The address of a clip, when it is one of Apple's; `null` for anything else.
 * @param {unknown} value
 */
export function findClipUrl(value) {
  return findHttpsUrl(value, (hostname) => hostname.endsWith(`.${CLIP_DOMAIN}`));
}

/**
 * The address of a cover, when it is one of Apple's; `null` for anything else.
 * @param {unknown} value
 */
export function findCoverUrl(value) {
  return findHttpsUrl(value, (hostname) => hostname.endsWith(`.${COVER_DOMAIN}`));
}

/**
 * The address of a song's page in Apple Music; `null` for anything else.
 * @param {unknown} value
 */
export function findSongUrl(value) {
  return findHttpsUrl(value, (hostname) => hostname === SONG_HOST);
}

/**
 * The address of a song's cover as a square image. Apple gives a template, with `{w}` and `{h}`
 * where the size goes and, in some answers, `{f}` for the format.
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
  return findCoverUrl(address);
}

/**
 * The address as the URL parser spells it, with what could end a link early written as escapes,
 * when it is plain `https` on a host that passes.
 * @param {unknown} value
 * @param {(hostname: string) => boolean} isAllowedHost
 * @returns {string | null}
 */
function findHttpsUrl(value, isAllowedHost) {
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
  const isAllowed = isPlainHttps && isAllowedHost(url.hostname);
  if (!isAllowed) {
    return null;
  }
  // Measured again as it is handed on: letters outside ASCII are each written as several escapes.
  const address = url.href.replace(UNSAFE_CHARACTER, encodeCharacter);
  return address.length <= URL_MAX_LENGTH ? address : null;
}

/** @param {string} character */
function encodeCharacter(character) {
  return `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;
}
