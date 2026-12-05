import { AppleMusicError, fetchStorefront, requestAppleMusic } from './apple-music-api.mjs';
import { findArtworkUrl, findClipUrl, findSongUrl } from './apple-url.mjs';

/**
 * Looks songs up in Apple's catalog. Claude picks songs by title and artist; the catalog knows
 * them by id, in the spelling and the versions Apple has. Each song comes back with the result
 * that fits best and two flags, whether its title and its artist are the ones asked for, so a
 * cover, a tribute band or another song of the same artist is seen and not saved by mistake.
 */

const SEARCH_RESULT_LIMIT = 5;
const SEARCH_CONCURRENCY = 5;
const SONG_LIMIT = 100;
const TEXT_MAX_LENGTH = 200;
const ALTERNATIVE_LIMIT = 3;
// What joins the artists of a song in a credit: "Queen & David Bowie", "A feat. B", "A, B and C".
const ARTIST_SEPARATOR = /\s*(?:[,&+/]|\bfeat(?:uring)?\b\.?|\bft\b\.?|\bwith\b|\band\b)\s*/iu;
// What a title carries after its name: "(Live)", "[Remastered]", " - Single Version".
const TITLE_QUALIFIER = /\([^)]*\)|\[[^\]]*\]|\s[-–—]\s.*$/gu;

/**
 * @typedef {{ title: string, artist: string }} Song
 * @typedef {object} CatalogSong
 * @property {string} id The catalog's id of the song, which a saved playlist lists.
 * @property {string} title
 * @property {string} artist
 * @property {string | null} album
 * @property {string | null} releaseDate
 * @property {string | null} previewUrl
 *   A clip of the song, about 30 seconds, that anyone can play. Like the two below: an `https`
 *   address on one of Apple's hosts, or null.
 * @property {string | null} songUrl The song's page in Apple Music.
 * @property {string | null} artworkUrl The cover, as a small square image.
 * @typedef {object} SearchResult
 * @property {string} title As asked for.
 * @property {string} artist As asked for.
 * @property {CatalogSong | null} match
 * @property {boolean} isTitleMatch
 *   Whether the match's title is the one asked for, a version note aside ("Halo (Live)" is
 *   "Halo"). False means another song.
 * @property {boolean} isArtistMatch
 *   Whether one of the match's artists is one of those asked for. False is worth a look: a cover,
 *   or a spelling the comparison does not see through.
 * @property {CatalogSong[]} [alternatives]
 *   Other results of the same search: given when a flag is false, or when asked for.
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
      throw new Error(
        `Song ${index + 1} needs a "title" and an "artist": text of 1 to ${TEXT_MAX_LENGTH} characters.`,
      );
    }
    return { title: song.title.trim(), artist: song.artist.trim() };
  });
}

/**
 * Searches the songs in the storefront of the signed-in user and reports the results, as
 * `search.mjs` prints them.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {Song[]} songs
 * @param {{ hasAlternatives: boolean }} options Whether every result lists its alternatives.
 */
export async function buildSearchReport(session, songs, options) {
  const storefront = await fetchStorefront(session);
  const results = await searchSongs(session, storefront, songs);
  return {
    storefront,
    songCount: results.length,
    // How many songs have a match at all: whether each is the right one is in its two flags.
    matchedCount: results.filter((result) => result.match !== null).length,
    results: results.map((result) => {
      const isDoubtful = !result.isTitleMatch || !result.isArtistMatch;
      const shouldList = options.hasAlternatives || isDoubtful;
      const { alternatives, ...summary } = result;
      return shouldList ? { ...summary, alternatives } : summary;
    }),
  };
}

/**
 * Each song with what the catalog of the storefront has for it, a few at a time, in the same
 * order. Throws when Apple refuses the key or the sign-in: a song that fails alone says so itself.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {string} storefront
 * @param {Song[]} songs
 * @returns {Promise<(SearchResult & { alternatives: CatalogSong[] })[]>}
 */
export async function searchSongs(session, storefront, songs) {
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
 * @returns {Promise<SearchResult & { alternatives: CatalogSong[] }>}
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
    const isOwnProblem = error instanceof AppleMusicError && error.kind === 'unavailable';
    if (!isOwnProblem) {
      throw error;
    }
    const miss = { match: null, isTitleMatch: false, isArtistMatch: false, alternatives: [] };
    return { ...song, ...miss, problem: error.message };
  }
  const found = readCatalogSongs(body);
  const match = findBestMatch(found, song);
  return {
    ...song,
    match,
    isTitleMatch: match !== null && measureTitleFit(match.title, song.title) > 0,
    isArtistMatch: match !== null && isSameArtist(match.artist, song.artist),
    alternatives: found.filter((catalogSong) => catalogSong !== match).slice(0, ALTERNATIVE_LIMIT),
  };
}

/**
 * The result that fits what was asked for best: the right artist counts most, then the title,
 * and among equals the catalog's own order, which puts the best-known recording first.
 * @param {CatalogSong[]} found
 * @param {Song} song
 * @returns {CatalogSong | null}
 */
function findBestMatch(found, song) {
  let best = null;
  let bestFit = -1;
  for (const catalogSong of found) {
    const artistFit = isSameArtist(catalogSong.artist, song.artist) ? 3 : 0;
    const fit = artistFit + measureTitleFit(catalogSong.title, song.title);
    if (fit > bestFit) {
      best = catalogSong;
      bestFit = fit;
    }
  }
  return best;
}

/**
 * How well a catalog title fits the one asked for: 2 when they are the same, 1 when they are the
 * same once what follows the name is gone ("Halo (Live)", "Hey Jude - Remastered 2015"), 0 when
 * it is another song. A title that only holds the other is another song: "One" is not "One Tree
 * Hill", and "Revolution" is not "Revolution 9".
 * @param {string} found
 * @param {string} asked
 */
function measureTitleFit(found, asked) {
  if (buildPlainWords(found) === buildPlainWords(asked)) {
    return 2;
  }
  const foundName = buildPlainWords(found.replace(TITLE_QUALIFIER, ' '));
  const askedName = buildPlainWords(asked.replace(TITLE_QUALIFIER, ' '));
  const isSameName = foundName !== '' && foundName === askedName;
  return isSameName ? 1 : 0;
}

/**
 * Whether two credits share an artist: "Queen" and "Queen & David Bowie" do, "Simon and
 * Garfunkel" and "Simon & Garfunkel" do, "Queen" and "Queens of the Stone Age" do not, and
 * neither do "The Beatles" and "The Beatles Tribute Band".
 * @param {string} found
 * @param {string} asked
 */
function isSameArtist(found, asked) {
  const foundNames = buildArtistNames(found);
  return buildArtistNames(asked).some((name) => foundNames.includes(name));
}

/**
 * The names in a credit, each made plain, with the whole credit as one more name. A credit like
 * "Bob Marley & The Wailers" is one name: "The Wailers" alone is somebody else.
 * @param {string} credit
 */
function buildArtistNames(credit) {
  const parts = credit.split(ARTIST_SEPARATOR);
  const isOneName = parts.slice(1).some((part) => /^the\b/iu.test(part));
  const names = isOneName ? [credit] : [credit, ...parts];
  return names
    .map((name) =>
      buildPlainWords(name)
        // "Simon and Garfunkel" is "Simon & Garfunkel", and "Beatles" is "The Beatles".
        .replace(/\band\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^the /, ''),
    )
    .filter((name) => name !== '');
}

/**
 * A name as lowercase words with no accents and no punctuation, so "Beyonce" is "Beyoncé". A
 * name made of punctuation alone ("!!!") is kept as it is written.
 * @param {string} name
 */
function buildPlainWords(name) {
  const words = name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, ' ')
    .trim();
  return words === '' ? name.trim().toLowerCase() : words;
}

/**
 * The songs of a search answer that have what a playlist needs. What Apple gives as an address is
 * kept only when it is one of Apple's: it is shown as a link and loaded by the preview page.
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
    previewUrl: findClipUrl(song.attributes.previews?.[0]?.url),
    songUrl: findSongUrl(song.attributes.url),
    artworkUrl: findArtworkUrl(song.attributes.artwork?.url),
  }));
}

/** @param {any} song */
function isCatalogSong(song) {
  const hasNames =
    typeof song?.attributes?.name === 'string' && typeof song?.attributes?.artistName === 'string';
  return typeof song?.id === 'string' && hasNames;
}

/** @param {unknown} value */
function isShortText(value) {
  const isText = typeof value === 'string' && value.length <= TEXT_MAX_LENGTH;
  return isText && value.trim() !== '';
}
