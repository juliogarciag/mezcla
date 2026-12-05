import { AppleMusicError, requestAppleMusic } from './apple-music-api.mjs';

/**
 * Looks songs up in Apple's catalog. Claude picks songs by title and artist; the catalog knows
 * them by id, in the spelling and the versions Apple has. Each song comes back with the best
 * match and a few others, so the conversation can settle a live take or a wrong artist.
 */

const SEARCH_RESULT_LIMIT = 5;
const SEARCH_CONCURRENCY = 5;
const SONG_LIMIT = 100;
const TEXT_MAX_LENGTH = 200;
const ALTERNATIVE_LIMIT = 3;

/**
 * @typedef {{ title: string, artist: string }} Song
 * @typedef {object} CatalogSong
 * @property {string} id The catalog's id of the song, which a saved playlist lists.
 * @property {string} title
 * @property {string} artist
 * @property {string | null} album
 * @property {string | null} releaseDate
 * @typedef {object} SearchResult
 * @property {string} title As asked for.
 * @property {string} artist As asked for.
 * @property {CatalogSong | null} match
 * @property {boolean} isArtistMatch
 *   Whether the match's artist is the one asked for. False is worth a look: a cover, or another
 *   song of the same name.
 * @property {CatalogSong[]} alternatives Other results of the same search.
 * @property {string} [problem] Why this song could not be looked up, when it was not a miss.
 */

/**
 * The songs in a script's input: a JSON array of `{ title, artist }`. Throws with what is wrong.
 * @param {string} text
 * @returns {Song[]}
 */
export function readSongs(text) {
  let songs;
  try {
    songs = JSON.parse(text);
  } catch {
    throw new Error('The songs are not valid JSON. Give an array of { "title", "artist" }.');
  }
  const isList = Array.isArray(songs) && songs.length > 0 && songs.length <= SONG_LIMIT;
  if (!isList) {
    throw new Error(`Give an array of 1 to ${SONG_LIMIT} songs, each { "title", "artist" }.`);
  }
  return songs.map((song, index) => {
    const isSong = isShortText(song?.title) && isShortText(song?.artist);
    if (!isSong) {
      throw new Error(`Song ${index + 1} needs a "title" and an "artist", both text.`);
    }
    return { title: song.title.trim(), artist: song.artist.trim() };
  });
}

/**
 * Each song with what the catalog of the storefront has for it, a few at a time, in the same
 * order. Throws only when Apple refuses the sign-in: a song that fails alone says so itself.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {string} storefront
 * @param {Song[]} songs
 * @returns {Promise<SearchResult[]>}
 */
export async function searchSongs(session, storefront, songs) {
  /** @type {SearchResult[]} */
  const results = [];
  for (let start = 0; start < songs.length; start += SEARCH_CONCURRENCY) {
    const batch = songs.slice(start, start + SEARCH_CONCURRENCY);
    results.push(
      ...(await Promise.all(batch.map((song) => searchSong(session, storefront, song)))),
    );
  }
  return results;
}

/**
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {string} storefront
 * @param {Song} song
 * @returns {Promise<SearchResult>}
 */
async function searchSong(session, storefront, song) {
  const query = new URLSearchParams({
    term: `${song.title} ${song.artist}`,
    types: 'songs',
    limit: String(SEARCH_RESULT_LIMIT),
  });
  let body;
  try {
    body = await requestAppleMusic(
      session,
      `/v1/catalog/${encodeURIComponent(storefront)}/search?${query}`,
    );
  } catch (error) {
    const isSessionEnded = error instanceof AppleMusicError && error.kind === 'session_ended';
    if (isSessionEnded) {
      throw error;
    }
    const problem = error instanceof Error ? error.message : 'The search failed.';
    return { ...song, match: null, isArtistMatch: false, alternatives: [], problem };
  }
  const found = readCatalogSongs(body);
  // The catalog's first result is its best guess, unless a later one is by the artist asked for.
  const byArtist = found.find((catalogSong) => isSameArtist(catalogSong.artist, song.artist));
  const match = byArtist ?? found[0] ?? null;
  return {
    ...song,
    match,
    isArtistMatch: byArtist !== undefined,
    alternatives: found.filter((catalogSong) => catalogSong !== match).slice(0, ALTERNATIVE_LIMIT),
  };
}

/**
 * The songs of a search answer that have what a playlist needs.
 * @param {any} body
 * @returns {CatalogSong[]}
 */
function readCatalogSongs(body) {
  const data = body?.results?.songs?.data;
  const songs = Array.isArray(data) ? data : [];
  return songs.filter(isCatalogSong).map((song) => ({
    id: song.id,
    title: song.attributes.name,
    artist: song.attributes.artistName,
    album: typeof song.attributes.albumName === 'string' ? song.attributes.albumName : null,
    releaseDate:
      typeof song.attributes.releaseDate === 'string' ? song.attributes.releaseDate : null,
  }));
}

/** @param {any} song */
function isCatalogSong(song) {
  const hasNames =
    typeof song?.attributes?.name === 'string' && typeof song?.attributes?.artistName === 'string';
  return typeof song?.id === 'string' && hasNames;
}

/**
 * Whether two spellings name the same artist: one holds the other once case, accents and
 * punctuation are gone, so "Beyonce" is "Beyoncé" and "Queen" is in "Queen & David Bowie".
 * @param {string} found
 * @param {string} asked
 */
function isSameArtist(found, asked) {
  const foundName = buildPlainName(found);
  const askedName = buildPlainName(asked);
  const hasNames = foundName !== '' && askedName !== '';
  return hasNames && (foundName.includes(askedName) || askedName.includes(foundName));
}

/** @param {string} name */
function buildPlainName(name) {
  return name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]/gu, '');
}

/** @param {unknown} value */
function isShortText(value) {
  const isText = typeof value === 'string' && value.length <= TEXT_MAX_LENGTH;
  return isText && value.trim() !== '';
}
