import { findClipUrl, findCoverUrl, findSongUrl } from './apple-url.mjs';

/**
 * The list the preview page shows: what `preview.mjs` is given, checked, and what the page is
 * sent to draw its cards from. Everything in it came from Apple's catalog through a conversation,
 * so every text is cut to what can be read and an address is kept only when `apple-url.mjs` lets
 * it through. The page writes the texts as text and never as markup.
 */

const SONG_LIMIT = 300;
const NAME_MAX_LENGTH = 100;
const ASKED_TEXT_MAX_LENGTH = 200;
// The catalog's own titles are longer than what is asked for: "(Remastered 2011) [feat. ...]".
const CATALOG_TEXT_MAX_LENGTH = 300;
// A catalog id is digits; a library one has letters and dots. Anything else is not an id.
const ID_PATTERN = /^[A-Za-z0-9.]{1,64}$/;
// What is not text to read: control characters, and the marks that turn the direction of what
// follows them, which can make a title read as another one.
const UNREADABLE_CHARACTER = /[\p{Cc}\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;
const INPUT_SHAPE = '{ "name", "songs" }, each song as search.mjs printed it';

/**
 * @typedef {object} PreviewMatch What the catalog has for a song, as much of it as the page shows.
 * @property {string | null} id
 * @property {string} title
 * @property {string} artist
 * @property {string | null} album
 * @property {string | null} previewUrl
 * @property {string | null} songUrl
 * @property {string | null} artworkUrl
 * @typedef {{ title: string, artist: string, match: PreviewMatch | null }} PreviewSong
 * @typedef {{ name: string, songs: PreviewSong[] }} Preview
 *
 * @typedef {object} PageSong One card of the page, as the page's script is sent it.
 * @property {string} key What tells this song from the others of the list, the same after a
 *   revision: a clip that is playing goes on when its song's key is still there.
 * @property {boolean} isMissing Whether the catalog has no match for it.
 * @property {string} title
 * @property {string} credit The artist, and the album when there is one.
 * @property {string | null} asked What was asked for, when the match is spelled another way.
 * @property {string | null} clipUrl
 * @property {string | null} songUrl
 * @property {string | null} coverUrl
 * @typedef {{ name: string, summary: string, songs: PageSong[] }} PageList
 */

/**
 * The list in `preview.mjs`'s input: `{ name, songs }`, each song as `search.mjs` printed it.
 * An address that is not one of Apple's is dropped, and its song is shown without it. Throws
 * with what is wrong with anything else.
 * @param {string} text
 * @returns {Preview}
 */
export function readPreview(text) {
  let preview;
  try {
    preview = JSON.parse(text);
  } catch {
    throw new Error(`The preview is not valid JSON. Give ${INPUT_SHAPE}.`);
  }
  const name = readText(preview?.name);
  const isNamed = name !== null && name.length <= NAME_MAX_LENGTH;
  if (!isNamed) {
    throw new Error(`The preview needs a "name": text of 1 to ${NAME_MAX_LENGTH} characters.`);
  }
  const songs = preview.songs;
  const isList = Array.isArray(songs) && songs.length > 0 && songs.length <= SONG_LIMIT;
  if (!isList) {
    throw new Error(`Give 1 to ${SONG_LIMIT} "songs", each as search.mjs printed it.`);
  }
  return {
    name,
    songs: songs.map((song, index) => readPreviewSong(song, index + 1)),
  };
}

/**
 * What the page is sent: one card a song, with every text ready to show.
 * @param {Preview} preview
 * @returns {PageList}
 */
export function buildPageList(preview) {
  /** @type {Map<string, number>} */
  const keyCounts = new Map();
  return {
    name: preview.name,
    summary: buildSummary(preview.songs.length, countClips(preview)),
    songs: preview.songs.map((song) => buildPageSong(song, keyCounts)),
  };
}

/**
 * How many songs of the list have a clip to play.
 * @param {Preview} preview
 */
export function countClips(preview) {
  return preview.songs.filter((song) => song.match !== null && song.match.previewUrl !== null)
    .length;
}

/**
 * @param {any} song
 * @param {number} position
 * @returns {PreviewSong}
 */
function readPreviewSong(song, position) {
  const title = readText(song?.title);
  const artist = readText(song?.artist);
  const isSong = isShort(title, ASKED_TEXT_MAX_LENGTH) && isShort(artist, ASKED_TEXT_MAX_LENGTH);
  if (!isSong) {
    throw new Error(
      `Song ${position} needs a "title" and an "artist": text of 1 to ${ASKED_TEXT_MAX_LENGTH} characters.`,
    );
  }
  return {
    title,
    artist,
    match: readPreviewMatch(song.match, position),
  };
}

/**
 * @param {any} match
 * @param {number} position
 * @returns {PreviewMatch | null}
 */
function readPreviewMatch(match, position) {
  const isMissing = match === null || match === undefined;
  if (isMissing) {
    return null;
  }
  // The catalog's own text is taken at any length and cut: it is what search.mjs printed.
  const title = readText(match.title);
  const artist = readText(match.artist);
  const isMatch = title !== null && artist !== null;
  if (!isMatch) {
    throw new Error(
      `Song ${position}'s "match" is null or what search.mjs printed for it: it needs a "title" and an "artist".`,
    );
  }
  return {
    id: readId(match.id),
    title: clampText(title),
    artist: clampText(artist),
    album: readAlbum(match.album),
    previewUrl: findClipUrl(match.previewUrl),
    songUrl: findSongUrl(match.songUrl),
    artworkUrl: findCoverUrl(match.artworkUrl),
  };
}

/**
 * @param {PreviewSong} song
 * @param {Map<string, number>} keyCounts How many songs before this one had each key.
 * @returns {PageSong}
 */
function buildPageSong(song, keyCounts) {
  const match = song.match;
  if (match === null) {
    return {
      key: takeKey(`missing ${song.title} ${song.artist}`, keyCounts),
      isMissing: true,
      title: song.title,
      credit: song.artist,
      asked: null,
      clipUrl: null,
      songUrl: null,
      coverUrl: null,
    };
  }
  return {
    key: takeKey(match.id ?? `unnamed ${match.title} ${match.artist}`, keyCounts),
    isMissing: false,
    title: match.title,
    credit: match.album === null ? match.artist : `${match.artist} · ${match.album}`,
    asked: findAskedNote(song, match),
    clipUrl: match.previewUrl,
    songUrl: match.songUrl,
    coverUrl: match.artworkUrl,
  };
}

/**
 * A key no other song of the list has: a song listed twice is told apart by its turn.
 * @param {string} name
 * @param {Map<string, number>} keyCounts
 */
function takeKey(name, keyCounts) {
  const turn = (keyCounts.get(name) ?? 0) + 1;
  keyCounts.set(name, turn);
  return `${name} #${turn}`;
}

/**
 * What was asked for, said under a match that is spelled another way: a wrong song or a wrong
 * version is seen where it is heard.
 * @param {PreviewSong} song
 * @param {PreviewMatch} match
 * @returns {string | null}
 */
function findAskedNote(song, match) {
  const isAsSpelled =
    buildComparable(match.title) === buildComparable(song.title) &&
    buildComparable(match.artist) === buildComparable(song.artist);
  return isAsSpelled ? null : `Asked for: ${song.title} by ${song.artist}`;
}

/** @param {string} text */
function buildComparable(text) {
  return text.normalize('NFKC').toLowerCase();
}

/**
 * @param {number} songCount
 * @param {number} clipCount
 */
function buildSummary(songCount, clipCount) {
  const songs = songCount === 1 ? '1 song' : `${songCount} songs`;
  return `${songs} · ${clipCount} with a clip of about 30 seconds`;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function readId(value) {
  const isId = typeof value === 'string' && ID_PATTERN.test(value);
  return isId ? value : null;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function readAlbum(value) {
  const album = readText(value);
  return album === null ? null : clampText(album);
}

/**
 * A catalog text cut to what the page shows, by whole characters: an emoji is never halved.
 * @param {string} text
 */
function clampText(text) {
  return Array.from(text).slice(0, CATALOG_TEXT_MAX_LENGTH).join('');
}

/**
 * Text with what is not to be read taken out, or null when nothing is left or it was not text.
 * @param {unknown} value
 * @returns {string | null}
 */
function readText(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const text = value.replace(UNREADABLE_CHARACTER, ' ').trim();
  return text === '' ? null : text;
}

/**
 * @param {string | null} text
 * @param {number} maxLength
 * @returns {text is string}
 */
function isShort(text, maxLength) {
  return text !== null && text.length <= maxLength;
}
