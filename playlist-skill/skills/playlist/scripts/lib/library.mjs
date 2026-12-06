import { AppleMusicError, readFirstId, requestAppleMusic } from './apple-music-api.mjs';

/**
 * Saving a playlist to the user's library, inside one folder so what the skill made stays
 * together and apart from the playlists the user made by hand, and adding songs to the end of a
 * playlist of that folder.
 */

/** The library folder playlists are saved in. Apple shows it as it is written here. */
const FOLDER_NAME = 'mezcla';
// A library with more folders than these pages hold is not searched further for ours.
const FOLDER_PAGE_LIMIT = 20;
const NAME_MAX_LENGTH = 100;
const DESCRIPTION_MAX_LENGTH = 1000;
const TRACK_LIMIT = 300;
// A catalog id is digits. Letters and dots are let through for ids Apple may shape otherwise.
const TRACK_ID_PATTERN = /^[A-Za-z0-9.]{1,64}$/;
// A library playlist's id as Apple writes it: "p." and letters. It goes into a path.
const PLAYLIST_ID_PATTERN = /^p\.[A-Za-z0-9_-]{1,64}$/;
// The most Apple gives of a folder's playlists or of a playlist's tracks in one answer.
const PAGE_SIZE = 100;
// A folder or a playlist that these pages do not hold whole is not added to: see fetchItems.
const PAGE_LIMIT = 30;
// How many of the folder's playlists a message names when the one asked for is not there.
const LISTED_NAME_LIMIT = 20;
// What a name from the library is shown without: control characters, and the marks that turn
// text around or hide in it. JSON escapes the rest of what could break a line.
const UNSHOWN_CHARACTERS =
  /[\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

/**
 * @typedef {object} PlaylistToSave
 * @property {string} name
 * @property {string} description
 * @property {string[]} trackIds Catalog ids of the songs, in order.
 */

/**
 * The playlist in a script's input: `{ name, description?, trackIds }`. Throws with what is wrong.
 * @param {string} text
 * @returns {PlaylistToSave}
 */
export function readPlaylist(text) {
  let playlist;
  try {
    playlist = JSON.parse(text);
  } catch {
    throw new Error('The playlist is not valid JSON. Give { "name", "description", "trackIds" }.');
  }
  const name = playlist?.name;
  const hasName = typeof name === 'string' && name.trim() !== '' && name.length <= NAME_MAX_LENGTH;
  if (!hasName) {
    throw new Error(`The playlist needs a "name" of 1 to ${NAME_MAX_LENGTH} characters.`);
  }
  const description = playlist.description ?? '';
  const hasDescription =
    typeof description === 'string' && description.length <= DESCRIPTION_MAX_LENGTH;
  if (!hasDescription) {
    throw new Error(`"description" is text of at most ${DESCRIPTION_MAX_LENGTH} characters.`);
  }
  const trackIds = playlist.trackIds;
  const hasTracks =
    Array.isArray(trackIds) && trackIds.length > 0 && trackIds.length <= TRACK_LIMIT;
  if (!hasTracks) {
    throw new Error(`"trackIds" is a list of 1 to ${TRACK_LIMIT} catalog ids from search.mjs.`);
  }
  trackIds.forEach((id, index) => {
    const isTrackId = typeof id === 'string' && TRACK_ID_PATTERN.test(id);
    if (!isTrackId) {
      throw new Error(`Track ${index + 1} is not a catalog id: use the "id" search.mjs gave.`);
    }
  });
  return { name: name.trim(), description, trackIds };
}

/**
 * Saves the playlist and reports what was sent and where, as `save.mjs` prints it. `trackCount`
 * is how many ids were sent: Apple leaves out, without a word, an id its catalog no longer has.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {PlaylistToSave} playlist
 */
export async function buildSaveReport(session, playlist) {
  const saved = await savePlaylist(session, playlist);
  return {
    name: playlist.name,
    trackCount: playlist.trackIds.length,
    folder: FOLDER_NAME,
    ...saved,
  };
}

/**
 * Creates the playlist in the user's library, in the folder named FOLDER_NAME, which it creates
 * when the library has none.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {PlaylistToSave} playlist
 * @returns {Promise<{ playlistId: string | null, isFolderCreated: boolean }>}
 */
async function savePlaylist(session, playlist) {
  const existingFolderId = await findFolderId(session);
  const folderId = existingFolderId ?? (await createFolder(session));
  const body = await requestAppleMusic(session, '/v1/me/library/playlists', {
    body: {
      attributes: { name: playlist.name, description: playlist.description },
      relationships: {
        tracks: { data: playlist.trackIds.map((id) => ({ id, type: 'songs' })) },
        parent: { data: [{ id: folderId, type: 'library-playlist-folders' }] },
      },
    },
  });
  return { playlistId: readFirstId(body), isFolderCreated: existingFolderId === null };
}

/**
 * The id of the user's folder named FOLDER_NAME, or null when their library has none.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @returns {Promise<string | null>}
 */
export async function findFolderId(session) {
  /** @type {string | null} */
  let path = '/v1/me/library/playlist-folders';
  for (let page = 0; page < FOLDER_PAGE_LIMIT && path !== null; page += 1) {
    // A library with no folders at all may answer 404 where another answers an empty list.
    const body = await requestAppleMusic(session, path, { isMissingAllowed: true });
    const folders = Array.isArray(body?.data) ? body.data : [];
    const folder = folders.find(isOwnFolder);
    if (folder !== undefined) {
      return folder.id;
    }
    // Apple gives the next page as a path on its own API.
    const next = body?.next;
    const hasNextPage = typeof next === 'string' && next.startsWith('/v1/me/library/');
    path = hasNextPage ? next : null;
  }
  return null;
}

/** @param {any} folder */
function isOwnFolder(folder) {
  const name = folder?.attributes?.name;
  const hasName = typeof name === 'string' && name.toLowerCase() === FOLDER_NAME;
  return hasName && typeof folder?.id === 'string';
}

/** @param {import('./apple-music-api.mjs').AppleMusicSession} session */
async function createFolder(session) {
  const body = await requestAppleMusic(session, '/v1/me/library/playlist-folders', {
    body: { attributes: { name: FOLDER_NAME } },
  });
  const id = readFirstId(body);
  if (id === null) {
    throw new AppleMusicError(
      'unavailable',
      `Apple Music did not create the ${FOLDER_NAME} folder.`,
    );
  }
  return id;
}

/**
 * @typedef {object} Addition
 * @property {string | null} playlistId The id `save.mjs` printed, or null when a name is given.
 * @property {string | null} name The playlist's name, or null when an id is given.
 * @property {string[]} trackIds Catalog ids of the songs to add, in order, each once.
 */

/**
 * The addition in a script's input: `{ playlistId, trackIds }` or `{ name, trackIds }`. Throws
 * with what is wrong.
 * @param {string} text
 * @returns {Addition}
 */
export function readAddition(text) {
  let addition;
  try {
    addition = JSON.parse(text);
  } catch {
    throw new Error(
      'The addition is not valid JSON. Give { "playlistId", "trackIds" } or { "name", "trackIds" }.',
    );
  }
  const playlistId = addition?.playlistId ?? null;
  const name = addition?.name ?? null;
  const hasOneTarget = (playlistId === null) !== (name === null);
  if (!hasOneTarget) {
    throw new Error(
      'Say which playlist with "playlistId" (the one save.mjs printed) or with "name", not both.',
    );
  }
  const isPlaylistId =
    playlistId === null || (typeof playlistId === 'string' && PLAYLIST_ID_PATTERN.test(playlistId));
  if (!isPlaylistId) {
    throw new Error('"playlistId" is not a playlist\'s id: use the "playlistId" save.mjs printed.');
  }
  const isName =
    name === null ||
    (typeof name === 'string' && name.trim() !== '' && name.length <= NAME_MAX_LENGTH);
  if (!isName) {
    throw new Error(`"name" is the playlist's name, of 1 to ${NAME_MAX_LENGTH} characters.`);
  }
  const trackIds = addition.trackIds;
  const hasTracks =
    Array.isArray(trackIds) && trackIds.length > 0 && trackIds.length <= TRACK_LIMIT;
  if (!hasTracks) {
    throw new Error(`"trackIds" is a list of 1 to ${TRACK_LIMIT} catalog ids from search.mjs.`);
  }
  trackIds.forEach((id, index) => {
    const isTrackId = typeof id === 'string' && TRACK_ID_PATTERN.test(id);
    if (!isTrackId) {
      throw new Error(`Track ${index + 1} is not a catalog id: use the "id" search.mjs gave.`);
    }
  });
  return {
    playlistId,
    name: name === null ? null : name.trim(),
    trackIds: [...new Set(trackIds)],
  };
}

/**
 * Adds the songs to the end of a playlist of the folder named FOLDER_NAME and reports what was
 * sent, as `add.mjs` prints it. A playlist that is not in that folder is refused, and a song the
 * playlist already holds is left out and named in `skippedTrackIds`. Apple adds at the end only.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {Addition} addition
 */
export async function buildAddReport(session, addition) {
  const folderId = await findFolderId(session);
  if (folderId === null) {
    throw new Error(
      `Nothing was added: no ${FOLDER_NAME} folder was found in your library, so no playlist to add to. One made by a save a moment ago can take a minute to show up.`,
    );
  }
  const playlist = findPlaylist(await fetchFolderPlaylists(session, folderId), addition);
  if (!playlist.canEdit) {
    throw new Error(
      `Nothing was added: Apple Music says the playlist ${buildQuotedName(playlist.name)} cannot be changed. Songs are added to a playlist of your own only.`,
    );
  }
  const heldTrackIds = await fetchHeldTrackIds(session, playlist.id);
  const addedTrackIds = addition.trackIds.filter((id) => !heldTrackIds.has(id));
  const skippedTrackIds = addition.trackIds.filter((id) => heldTrackIds.has(id));
  if (addedTrackIds.length > 0) {
    await requestAppleMusic(session, buildTracksPath(playlist.id), {
      body: { data: addedTrackIds.map((id) => ({ id, type: 'songs' })) },
    });
  }
  return {
    playlistId: playlist.id,
    name: buildPrintedName(playlist.name),
    folder: FOLDER_NAME,
    position: 'end',
    addedCount: addedTrackIds.length,
    addedTrackIds,
    skippedTrackIds,
  };
}

/**
 * @typedef {object} FolderPlaylist
 * @property {string} id
 * @property {string} name
 * @property {boolean} canEdit False only when Apple says the playlist cannot be changed.
 */

/**
 * The playlists directly inside a folder of the user's library.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {string} folderId
 * @returns {Promise<FolderPlaylist[]>}
 */
async function fetchFolderPlaylists(session, folderId) {
  // The id is Apple's and goes into a path: one that is not shaped like an id is not used.
  if (!PLAYLIST_ID_PATTERN.test(folderId)) {
    throw new AppleMusicError(
      'unavailable',
      `Nothing was added: Apple Music gave the ${FOLDER_NAME} folder an id that cannot be used.`,
    );
  }
  const children = await fetchItems(session, {
    path: `/v1/me/library/playlist-folders/${folderId}/children`,
    description: `the ${FOLDER_NAME} folder`,
  });
  // A playlist that came on two pages, the folder having changed between them, is one playlist.
  const playlists = new Map(children.filter(isPlaylist).map((child) => [child.id, child]));
  return [...playlists.values()].map((child) => ({
    id: child.id,
    name: typeof child.attributes?.name === 'string' ? child.attributes.name : '',
    canEdit: child.attributes?.canEdit !== false,
  }));
}

/** @param {any} child */
function isPlaylist(child) {
  const hasPlaylistId = typeof child?.id === 'string' && PLAYLIST_ID_PATTERN.test(child.id);
  return child?.type === 'library-playlists' && hasPlaylistId;
}

/**
 * The folder's playlist an addition is for, by its id or by its name. Throws when the folder has
 * none such, or several of that name.
 * @param {FolderPlaylist[]} playlists
 * @param {Addition} addition
 * @returns {FolderPlaylist}
 */
function findPlaylist(playlists, addition) {
  if (addition.playlistId !== null) {
    const playlist = playlists.find((candidate) => candidate.id === addition.playlistId);
    if (playlist === undefined) {
      throw new Error(
        `Nothing was added: that playlist is not in the ${FOLDER_NAME} folder of your library, and songs are added to no other. A playlist saved a moment ago can take a minute to show up there. ${buildFolderListing(playlists)}`,
      );
    }
    return playlist;
  }
  const wantedName = buildComparedName(addition.name ?? '');
  const namesakes = playlists.filter(
    (candidate) => buildComparedName(candidate.name) === wantedName,
  );
  if (namesakes.length === 0) {
    throw new Error(
      `Nothing was added: no playlist of that name is in the ${FOLDER_NAME} folder of your library, and songs are added to no other. A playlist saved a moment ago can take a minute to show up there. ${buildFolderListing(playlists)}`,
    );
  }
  if (namesakes.length > 1) {
    throw new Error(
      `Nothing was added: ${namesakes.length} playlists of that name are in the ${FOLDER_NAME} folder, and nothing tells them apart. Rename one in the Music app, then add by its name.`,
    );
  }
  return /** @type {FolderPlaylist} */ (namesakes[0]);
}

/**
 * A name as two of them are compared: capitals, spaces around it and the way an accent is
 * written aside.
 * @param {string} name
 */
function buildComparedName(name) {
  return name.normalize('NFC').trim().toLowerCase();
}

/**
 * A name from the user's library as it is printed: cut to the length a name may have, and without
 * the characters that could change how a terminal or a reader shows the line.
 * @param {string} name
 */
function buildPrintedName(name) {
  return name.slice(0, NAME_MAX_LENGTH).replace(UNSHOWN_CHARACTERS, '?');
}

/** @param {string} name */
function buildQuotedName(name) {
  return JSON.stringify(buildPrintedName(name));
}

/**
 * The names of the folder's playlists, for a message that could not find one.
 * @param {FolderPlaylist[]} playlists
 */
function buildFolderListing(playlists) {
  if (playlists.length === 0) {
    return 'The folder holds no playlist.';
  }
  const names = playlists
    .slice(0, LISTED_NAME_LIMIT)
    .map((playlist) => buildQuotedName(playlist.name));
  const rest = playlists.length - names.length;
  const restText = rest > 0 ? `, and ${rest} more` : '';
  return `It holds: ${names.join(', ')}${restText}.`;
}

/**
 * Every id a playlist's songs go by: the catalog id of each, which is what `search.mjs` gives and
 * an addition lists, and its id in the library.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {string} playlistId
 * @returns {Promise<Set<string>>}
 */
async function fetchHeldTrackIds(session, playlistId) {
  const tracks = await fetchItems(session, {
    path: buildTracksPath(playlistId),
    description: 'the playlist',
  });
  /** @type {Set<string>} */
  const heldTrackIds = new Set();
  for (const track of tracks) {
    const playParams = track?.attributes?.playParams;
    const ids = [playParams?.catalogId, playParams?.purchasedId, playParams?.id, track?.id];
    for (const id of ids) {
      if (typeof id === 'string') {
        heldTrackIds.add(id);
      }
    }
  }
  return heldTrackIds;
}

/** @param {string} playlistId An id that passed PLAYLIST_ID_PATTERN. */
function buildTracksPath(playlistId) {
  return `/v1/me/library/playlists/${playlistId}/tracks`;
}

/**
 * Everything a list of the user's library holds, page after page. Throws unless the list was
 * read whole: an add decided on a part of a list could add a song twice, or miss the playlist
 * that is there. So it throws for a list longer than PAGE_LIMIT pages, for a next page Apple
 * names that is not a page of this list, for a page that is missing or is no list, and for a page
 * that holds nothing while Apple says there is more. Only a 404 to the first page is an answer,
 * an empty list: Apple gives it for a playlist with no songs.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {{ path: string, description: string }} list
 * @returns {Promise<any[]>}
 */
async function fetchItems(session, list) {
  /** @type {any[]} */
  const items = [];
  /** @type {string | null} */
  let path = `${list.path}?limit=${PAGE_SIZE}`;
  for (let page = 0; page < PAGE_LIMIT && path !== null; page += 1) {
    const body = await requestAppleMusic(session, path, { isMissingAllowed: page === 0 });
    const isEmptyList = body === null && page === 0;
    if (isEmptyList) {
      return items;
    }
    const pageItems = body?.data;
    if (!Array.isArray(pageItems)) {
      throw new Error(buildUnreadMessage(list.description, 'Apple Music gave a part of it only'));
    }
    items.push(...pageItems);
    path = buildNextPath(list, { next: body.next, total: body.meta?.total, count: items.length });
    // A page with nothing on it and more to come would be asked for again and again.
    const isStuck = pageItems.length === 0 && path !== null;
    if (isStuck) {
      throw new Error(buildUnreadMessage(list.description, 'Apple Music gave a part of it only'));
    }
  }
  if (path !== null) {
    throw new Error(buildUnreadMessage(list.description, `it is longer than ${PAGE_LIMIT} pages`));
  }
  return items;
}

/**
 * The path of a list's next page, or null when the list has been read whole. Apple gives the
 * next page as a path on its own API with the place to go on from, and only a page of the same
 * list is followed: any other throws. When Apple names none but counts more entries than were
 * read, the next page is asked for by its place.
 * @param {{ path: string, description: string }} list
 * @param {{ next: unknown, total: unknown, count: number }} page
 * @returns {string | null}
 */
function buildNextPath(list, page) {
  const query = new URLSearchParams();
  const hasNext = page.next !== undefined && page.next !== null;
  if (hasNext) {
    const isSameList = typeof page.next === 'string' && page.next.startsWith(`${list.path}?`);
    if (!isSameList) {
      throw new Error(
        buildUnreadMessage(list.description, 'Apple Music named a next page that is not its own'),
      );
    }
    const nextQuery = /** @type {string} */ (page.next).slice(list.path.length + 1);
    new URLSearchParams(nextQuery).forEach((value, key) => query.set(key, value));
  } else {
    const hasMore = typeof page.total === 'number' && page.total > page.count;
    if (!hasMore) {
      return null;
    }
    query.set('offset', String(page.count));
  }
  query.set('limit', String(PAGE_SIZE));
  return `${list.path}?${query}`;
}

/**
 * @param {string} description
 * @param {string} reason
 */
function buildUnreadMessage(description, reason) {
  return `Nothing was added: ${description} could not be read whole (${reason}), so what it already holds is not known. Add the songs in the Music app.`;
}
