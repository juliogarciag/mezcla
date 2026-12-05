import { findClipUrl, findCoverUrl, findSongUrl } from './apple-url.mjs';

/**
 * The list the preview page shows: what `preview.mjs` is given, checked, and what the page is
 * sent to draw its cards from. Everything in it came from Apple's catalog through a conversation,
 * so every text is cut to what can be read and an address is kept only when `apple-url.mjs` lets
 * it through. The page writes the texts as text and never as markup.
 *
 * A list may come with honorable mentions: songs that are not in the playlist and that the page
 * may swap in. They are checked as the songs are. A swap brings nothing new: the list stays as it
 * was sent, and an arrangement says which of its checked entries is at which place.
 */

const SONG_LIMIT = 300;
const NAME_MAX_LENGTH = 100;
const ASKED_TEXT_MAX_LENGTH = 200;
// The catalog's own titles are longer than what is asked for: "(Remastered 2011) [feat. ...]".
const CATALOG_TEXT_MAX_LENGTH = 300;
// A catalog id is digits; a library one has letters and dots. Anything else is not an id.
const ID_PATTERN = /^[A-Za-z0-9.]{1,64}$/;
// What is not text to read: control characters, line and paragraph separators, the marks that
// turn the direction of what follows them, which can make a title read as another one, and the
// tag characters, which no page shows and a model reads.
const UNREADABLE_CHARACTER =
  /[\p{Cc}\u061C\u200B\u200E\u200F\u2028-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;
const INPUT_SHAPE = '{ "name", "songs", "mentions" }, each song as search.mjs printed it';
const REPLACED_NOTE_START = 'Replaced';
const FORMER_SONG_NOTE = 'Was in the playlist';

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
 *
 * @typedef {object} Preview The list as it was sent, checked.
 * @property {string} name
 * @property {PreviewSong[]} songs
 * @property {PreviewSong[]} mentions As many as the songs, or none. Each has a match with an id.
 * @property {number | null} revision The revision of the page's list this one was made from,
 *   when the sender read it first.
 *
 * @typedef {object} Arrangement Where each entry of a preview is, after the swaps made on the
 *   page. An entry's number is its turn among the songs, then among the mentions, as sent.
 * @property {Preview} preview
 * @property {number[]} songSlots The entry at each place of the playlist.
 * @property {number[]} mentionSlots The entry at each place among the mentions.
 *
 * @typedef {object} SongSwap What a page asks for: one place of the playlist for one mention.
 * @property {number} songPosition From 1.
 * @property {number} mentionPosition From 1.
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
 * @property {string | null} swapNote What a swap made of it: which song it replaced in the
 *   playlist, or that it was in the playlist.
 *
 * @typedef {object} PageList
 * @property {string} name
 * @property {string} summary
 * @property {number} revision
 * @property {PageSong[]} songs
 * @property {PageSong[]} mentions
 *
 * @typedef {object} ListedSong A song as the catalog spells it, or as it was asked for when the
 *   catalog has none.
 * @property {string} title
 * @property {string} artist
 * @property {string | null} id
 * @property {string | null} asked What was asked for, when the match is spelled another way:
 *   what the page says under it, so a match that may be another song is seen where it is read.
 *
 * @typedef {object} CurrentList What `preview.mjs --state` prints: the list as the page shows it.
 * @property {number} revision
 * @property {string | null} name Null before the first list.
 * @property {string[]} trackIds The ids of the playlist's songs that have a match, in order: what
 *   `save.mjs` takes.
 * @property {(ListedSong & { replaced: ListedSong | null })[]} songs `replaced` is the song that
 *   was sent at that place, when a swap put another one there.
 * @property {(ListedSong & { wasInPlaylist: boolean })[]} mentions
 */

/**
 * The list in `preview.mjs`'s input: `{ name, songs, mentions }`, each song as `search.mjs`
 * printed it, the mentions optional. An address that is not one of Apple's is dropped, and its
 * song is shown without it. Throws with what is wrong with anything else.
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
  const checkedSongs = songs.map((song, index) => readPreviewSong(song, `Song ${index + 1}`));
  return {
    name,
    songs: checkedSongs,
    mentions: readMentions(preview.mentions, checkedSongs),
    revision: readRevision(preview.revision),
  };
}

/**
 * A list as it was sent, with nothing swapped.
 * @param {Preview} preview
 * @returns {Arrangement}
 */
export function buildArrangement(preview) {
  const songCount = preview.songs.length;
  return {
    preview,
    songSlots: preview.songs.map((_, index) => index),
    mentionSlots: preview.mentions.map((_, index) => songCount + index),
  };
}

/**
 * The arrangement after one place of the playlist and one mention changed places, or null when
 * either position is not one of the list's. Nothing but two entries the list already had moves.
 * @param {Arrangement} arrangement
 * @param {SongSwap} swap
 * @returns {Arrangement | null}
 */
export function replaceSong(arrangement, swap) {
  const songIndex = swap.songPosition - 1;
  const mentionIndex = swap.mentionPosition - 1;
  const outgoingSlot = arrangement.songSlots[songIndex];
  const incomingSlot = arrangement.mentionSlots[mentionIndex];
  const isInList =
    Number.isInteger(songIndex) &&
    Number.isInteger(mentionIndex) &&
    outgoingSlot !== undefined &&
    incomingSlot !== undefined;
  if (!isInList) {
    return null;
  }
  const songSlots = [...arrangement.songSlots];
  const mentionSlots = [...arrangement.mentionSlots];
  songSlots[songIndex] = incomingSlot;
  mentionSlots[mentionIndex] = outgoingSlot;
  return { preview: arrangement.preview, songSlots, mentionSlots };
}

/**
 * Whether a swap made on the page has a song at another place than it was sent at.
 * @param {Arrangement} arrangement
 */
export function hasSwaps(arrangement) {
  return arrangement.songSlots.some((slot, index) => slot !== index);
}

/**
 * What the page is sent: one card a song, with every text ready to show, and the mentions the
 * same way.
 * @param {Arrangement} arrangement
 * @param {number} revision
 * @returns {PageList}
 */
export function buildPageList(arrangement, revision) {
  const preview = arrangement.preview;
  /** @type {Map<string, number>} */
  const songKeyCounts = new Map();
  /** @type {Map<string, number>} */
  const mentionKeyCounts = new Map();
  return {
    name: preview.name,
    summary: buildSummary({
      songCount: preview.songs.length,
      clipCount: countClips(arrangement),
      mentionCount: preview.mentions.length,
    }),
    revision,
    songs: arrangement.songSlots.map((slot, index) =>
      buildPageSong(getEntry(preview, slot), {
        keyCounts: songKeyCounts,
        swapNote: findReplacedNote(preview, { slot, index }),
      }),
    ),
    mentions: arrangement.mentionSlots.map((slot) =>
      buildPageSong(getEntry(preview, slot), {
        keyCounts: mentionKeyCounts,
        swapNote: isSentSong(preview, slot) ? FORMER_SONG_NOTE : null,
      }),
    ),
  };
}

/**
 * What `preview.mjs --state` prints: the playlist as the page shows it, with what a swap replaced.
 * @param {Arrangement | null} arrangement Null before the first list.
 * @param {number} revision
 * @returns {CurrentList}
 */
export function buildCurrentList(arrangement, revision) {
  if (arrangement === null) {
    return { revision, name: null, trackIds: [], songs: [], mentions: [] };
  }
  const preview = arrangement.preview;
  const songs = arrangement.songSlots.map((slot, index) => {
    const sentSong = getEntry(preview, index);
    return {
      ...buildListedSong(getEntry(preview, slot)),
      replaced: slot === index ? null : buildListedSong(sentSong),
    };
  });
  return {
    revision,
    name: preview.name,
    trackIds: songs.flatMap((song) => (song.id === null ? [] : [song.id])),
    songs,
    mentions: arrangement.mentionSlots.map((slot) => ({
      ...buildListedSong(getEntry(preview, slot)),
      wasInPlaylist: isSentSong(preview, slot),
    })),
  };
}

/**
 * How many songs of the playlist, as it is arranged, have a clip to play.
 * @param {Arrangement} arrangement
 */
export function countClips(arrangement) {
  return arrangement.songSlots.filter((slot) => {
    const match = getEntry(arrangement.preview, slot).match;
    return match !== null && match.previewUrl !== null;
  }).length;
}

/**
 * The entry of a list by its number: the songs as sent, then the mentions as sent.
 * @param {Preview} preview
 * @param {number} slot
 * @returns {PreviewSong}
 */
function getEntry(preview, slot) {
  const entry = preview.songs[slot] ?? preview.mentions[slot - preview.songs.length];
  if (entry === undefined) {
    throw new Error('The list has no such entry.');
  }
  return entry;
}

/**
 * Whether an entry was sent as a song of the playlist, not as a mention.
 * @param {Preview} preview
 * @param {number} slot
 */
function isSentSong(preview, slot) {
  return slot < preview.songs.length;
}

/**
 * What a card says of a song a swap put at a place: which song was sent there.
 * @param {Preview} preview
 * @param {{ slot: number, index: number }} place
 * @returns {string | null}
 */
function findReplacedNote(preview, place) {
  if (place.slot === place.index) {
    return null;
  }
  return `${REPLACED_NOTE_START} ${buildListedSong(getEntry(preview, place.index)).title}`;
}

/**
 * @param {PreviewSong} song
 * @returns {ListedSong}
 */
function buildListedSong(song) {
  const match = song.match;
  if (match === null) {
    return { title: song.title, artist: song.artist, id: null, asked: null };
  }
  return {
    title: match.title,
    artist: match.artist,
    id: match.id,
    asked: findAskedNote(song, match),
  };
}

/**
 * The mentions of a list: none, or as many as its songs, each with a match the catalog has an id
 * for and that the list does not hold already. A swapped-in song can then always be saved.
 * @param {unknown} mentions
 * @param {PreviewSong[]} songs
 * @returns {PreviewSong[]}
 */
function readMentions(mentions, songs) {
  // An empty list is none too: it is what a list read without mentions holds, and the server
  // reads again what the script read.
  const isEmptyList = Array.isArray(mentions) && mentions.length === 0;
  const isGiven = mentions !== undefined && mentions !== null && !isEmptyList;
  if (!isGiven) {
    return [];
  }
  const isList = Array.isArray(mentions) && mentions.length === songs.length;
  if (!isList) {
    throw new Error(
      `Give as many "mentions" as "songs" (${songs.length}), each as search.mjs printed it, or none.`,
    );
  }
  const listedIds = new Set(songs.map((song) => song.match?.id ?? null));
  return mentions.map((mention, index) => {
    const label = `Mention ${index + 1}`;
    const song = readPreviewSong(mention, label);
    const id = song.match?.id ?? null;
    if (id === null) {
      throw new Error(
        `${label} needs a "match" with an "id": a song the catalog does not have cannot be swapped in.`,
      );
    }
    if (listedIds.has(id)) {
      throw new Error(
        `${label} is already in the list: a mention is a song the playlist does not have, given once.`,
      );
    }
    listedIds.add(id);
    return song;
  });
}

/**
 * @param {unknown} revision
 * @returns {number | null}
 */
function readRevision(revision) {
  const isGiven = revision !== undefined && revision !== null;
  if (!isGiven) {
    return null;
  }
  const isRevision =
    typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0;
  if (!isRevision) {
    throw new Error('"revision" is the number preview.mjs --state printed, or left out.');
  }
  return revision;
}

/**
 * @param {any} song
 * @param {string} label Which one it is, for what is said when it is wrong: "Song 3".
 * @returns {PreviewSong}
 */
function readPreviewSong(song, label) {
  const title = readText(song?.title);
  const artist = readText(song?.artist);
  const isSong = isShort(title, ASKED_TEXT_MAX_LENGTH) && isShort(artist, ASKED_TEXT_MAX_LENGTH);
  if (!isSong) {
    throw new Error(
      `${label} needs a "title" and an "artist": text of 1 to ${ASKED_TEXT_MAX_LENGTH} characters.`,
    );
  }
  return {
    title,
    artist,
    match: readPreviewMatch(song.match, label),
  };
}

/**
 * @param {any} match
 * @param {string} label
 * @returns {PreviewMatch | null}
 */
function readPreviewMatch(match, label) {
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
      `${label}'s "match" is null or what search.mjs printed for it: it needs a "title" and an "artist".`,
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
 * @param {object} place
 * @param {Map<string, number>} place.keyCounts How many songs before this one had each key.
 * @param {string | null} place.swapNote
 * @returns {PageSong}
 */
function buildPageSong(song, place) {
  const match = song.match;
  if (match === null) {
    return {
      key: takeKey(`missing ${song.title} ${song.artist}`, place.keyCounts),
      isMissing: true,
      title: song.title,
      credit: song.artist,
      asked: null,
      clipUrl: null,
      songUrl: null,
      coverUrl: null,
      swapNote: place.swapNote,
    };
  }
  return {
    key: takeKey(match.id ?? `unnamed ${match.title} ${match.artist}`, place.keyCounts),
    isMissing: false,
    title: match.title,
    credit: match.album === null ? match.artist : `${match.artist} · ${match.album}`,
    asked: findAskedNote(song, match),
    clipUrl: match.previewUrl,
    songUrl: match.songUrl,
    coverUrl: match.artworkUrl,
    swapNote: place.swapNote,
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
 * @param {{ songCount: number, clipCount: number, mentionCount: number }} counts
 */
function buildSummary(counts) {
  const songs = counts.songCount === 1 ? '1 song' : `${counts.songCount} songs`;
  const summary = `${songs} · ${counts.clipCount} with a clip of about 30 seconds`;
  if (counts.mentionCount === 0) {
    return summary;
  }
  const mentions =
    counts.mentionCount === 1 ? '1 honorable mention' : `${counts.mentionCount} honorable mentions`;
  return `${summary} · ${mentions} to swap in`;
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
