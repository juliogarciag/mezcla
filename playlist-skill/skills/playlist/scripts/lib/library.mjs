import {
  AppleMusicError,
  fetchAppleMusic,
  readFirstId,
  requestAppleMusic,
} from './apple-music-api.mjs';

/**
 * Saving a playlist to the user's library, inside one folder so what the skill made stays
 * together and apart from the playlists the user made by hand.
 */

/** The library folder playlists are saved in. Apple shows it as it is written here. */
export const FOLDER_NAME = 'mezcla';
// A library with more folders than these pages hold is not searched further for ours.
const FOLDER_PAGE_LIMIT = 20;
const NAME_MAX_LENGTH = 100;
const DESCRIPTION_MAX_LENGTH = 1000;
const TRACK_LIMIT = 300;
// A catalog id is digits. Letters and dots are let through for ids Apple may shape otherwise.
const TRACK_ID_PATTERN = /^[A-Za-z0-9.]{1,64}$/;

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
 * Creates the playlist in the user's library, in the folder named FOLDER_NAME, which it creates
 * when the library has none.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {PlaylistToSave} playlist
 * @returns {Promise<{ playlistId: string | null, isFolderCreated: boolean }>}
 */
export async function savePlaylist(session, playlist) {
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
async function findFolderId(session) {
  /** @type {string | null} */
  let path = '/v1/me/library/playlist-folders';
  for (let page = 0; page < FOLDER_PAGE_LIMIT && path !== null; page += 1) {
    const response = await fetchLibraryPage(session, path);
    // A library with no folders at all.
    const isEmptyLibrary = response.status === 404 && page === 0;
    if (isEmptyLibrary) {
      return null;
    }
    if (!response.ok) {
      throw new AppleMusicError(
        'unavailable',
        `Apple Music did not list your playlist folders (status ${response.status}).`,
      );
    }
    const body = await response.json();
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

/**
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {string} path
 */
async function fetchLibraryPage(session, path) {
  let response;
  try {
    response = await fetchAppleMusic(session, path);
  } catch {
    throw new AppleMusicError('unavailable', 'Apple Music could not be reached.');
  }
  const isRefused = response.status === 401 || response.status === 403;
  if (isRefused) {
    throw new AppleMusicError(
      'session_ended',
      'Apple Music no longer accepts the stored sign-in. Run connect.mjs to sign in again.',
    );
  }
  return response;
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
