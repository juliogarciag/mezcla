import { routes } from '../../routes.ts';
import type { Song } from './playlist-generation.ts';

/**
 * Everything the app does with Apple Music, all of it in the browser (docs/decisions/0003):
 * signing the visitor in with Apple's MusicKit script, searching the catalog of their storefront
 * and saving a playlist to their library. The requests go from this page to Apple with two
 * tokens: the app's developer token, which Mezcla's server signs, and the visitor's Music User
 * Token, which MusicKit gets from Apple and keeps in this browser. The user token is sent to
 * Apple only: nothing here, and nothing that calls it, may put it in a request to Mezcla.
 */

const MUSICKIT_SCRIPT_URL = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
const API_URL = 'https://api.music.apple.com';

/** The library folder playlists are saved in. Apple shows it as it is written here. */
const FOLDER_NAME = 'mezcla';
const SEARCH_RESULT_LIMIT = 5;
const SEARCH_CONCURRENCY = 5;
// Square artwork at this many pixels: the review list shows it at 40, sharp on dense screens.
const ARTWORK_SIZE = 120;
// A developer token this close to its end is replaced before it is used.
const DEVELOPER_TOKEN_MARGIN_MILLISECONDS = 5 * 60 * 1000;
// A library with more folders than these pages hold is not searched further for ours.
const FOLDER_PAGE_LIMIT = 10;

/**
 * Why Apple Music could not be used. `not_configured`: the server has no MusicKit key.
 * `sign_in`: the visitor did not finish signing in, or has no Apple Music subscription.
 * `session_ended`: Apple no longer accepts the visitor's sign-in. `unavailable`: anything else.
 */
export type AppleMusicFailureKind = 'not_configured' | 'sign_in' | 'session_ended' | 'unavailable';

export class AppleMusicError extends Error {
  kind: AppleMusicFailureKind;

  constructor(kind: AppleMusicFailureKind, message: string) {
    super(message);
    this.name = 'AppleMusicError';
    this.kind = kind;
  }
}

/** What a request to Apple's API carries. It holds the visitor's user token: keep it here. */
export interface AppleMusicSession {
  developerToken: string;
  userToken: string;
  /** The visitor's storefront: the country whose catalog their library takes songs from. */
  storefront: string;
}

/** A song as the review list shows it: found in Apple's catalog, or not. */
export interface CatalogSong extends Song {
  isMatched: boolean;
  /** The catalog's id of the song, which a saved playlist lists. */
  appleMusicId: string | null;
  artworkUrl: string | null;
  /** A 30-second preview. */
  previewUrl: string | null;
}

export interface PlaylistToSave {
  name: string;
  description: string;
  /** Catalog ids of the songs, in order. */
  trackIds: string[];
}

/** The part of MusicKit on the Web this app uses. */
interface MusicKitInstance {
  isAuthorized: boolean;
  musicUserToken?: string | undefined;
  authorize: () => Promise<string | undefined>;
  unauthorize: () => Promise<unknown>;
}

interface MusicKitGlobal {
  configure: (configuration: {
    developerToken: string;
    app: { name: string; build: string };
  }) => Promise<MusicKitInstance>;
}

declare global {
  interface Window {
    MusicKit?: MusicKitGlobal;
  }
}

interface DeveloperToken {
  token: string;
  expiresAt: number;
}

// One of each for the page: MusicKit is a script that sets a global.
let developerToken: DeveloperToken | undefined;
let musicKitLoading: Promise<MusicKitGlobal> | undefined;
let musicKit: { instance: MusicKitInstance; developerToken: string } | undefined;
let storefront: string | undefined;
// The visitor's Music User Token, in this page's memory only. MusicKit keeps its own copy in the
// browser's storage; holding it here means a signed-in visitor is never sent to sign in twice.
let signedInUserToken: string | undefined;

/**
 * Gets Apple Music ready before the visitor asks for a playlist: a developer token, Apple's
 * script, and MusicKit configured with the token. Signing in opens a window, which a browser
 * allows only right after a click, so nothing slow may be left to do once the click comes.
 * Throws an AppleMusicError.
 */
export async function loadAppleMusic(): Promise<void> {
  await loadMusicKitInstance();
}

/**
 * Signs the visitor in to Apple Music when they are not, which opens Apple's window, and returns
 * what requests to Apple need. Call it from a click. Throws an AppleMusicError.
 */
export async function connectAppleMusic(): Promise<AppleMusicSession> {
  const instance = await loadMusicKitInstance();
  signedInUserToken ??= instance.isAuthorized ? instance.musicUserToken : undefined;
  const userToken = signedInUserToken ?? (await requestUserToken(instance));
  signedInUserToken = userToken;
  const token = await loadDeveloperToken();
  storefront ??= await fetchStorefront(token, userToken);
  return { developerToken: token, userToken, storefront };
}

/** Forgets the visitor's sign-in, after Apple stopped accepting it. The next connect asks again. */
export async function clearAppleMusicSignIn(): Promise<void> {
  storefront = undefined;
  signedInUserToken = undefined;
  try {
    await musicKit?.instance.unauthorize();
  } catch {
    // A sign-in that MusicKit cannot take back is one it no longer holds.
  }
}

/**
 * Looks each song up in the catalog of the visitor's storefront, a few at a time, and returns
 * them in the same order. A song the catalog does not have comes back not matched.
 */
export async function searchCatalogSongs(
  session: AppleMusicSession,
  songs: Song[],
): Promise<CatalogSong[]> {
  const catalogSongs: CatalogSong[] = [];
  for (let start = 0; start < songs.length; start += SEARCH_CONCURRENCY) {
    const batch = songs.slice(start, start + SEARCH_CONCURRENCY);
    catalogSongs.push(
      ...(await Promise.all(batch.map((song) => searchCatalogSong(session, song)))),
    );
  }
  return catalogSongs;
}

/**
 * The catalog's first result for `title artist`, or for the title alone when that finds nothing.
 * A matched song takes the catalog's spelling of its artist and title.
 */
export async function searchCatalogSong(
  session: AppleMusicSession,
  song: Song,
): Promise<CatalogSong> {
  const match =
    (await findCatalogMatch(session, `${song.title} ${song.artist}`)) ??
    (await findCatalogMatch(session, song.title));
  if (match === null) {
    return { ...song, isMatched: false, appleMusicId: null, artworkUrl: null, previewUrl: null };
  }
  return match;
}

/**
 * Creates the playlist in the visitor's library, in the folder named FOLDER_NAME, which it
 * creates when the library has none. Returns the id of the new playlist.
 */
export async function savePlaylist(
  session: AppleMusicSession,
  playlist: PlaylistToSave,
): Promise<string> {
  const folderId = (await findFolderId(session)) ?? (await createFolder(session));
  const body = await requestLibrary(session, '/v1/me/library/playlists', {
    attributes: { name: playlist.name, description: playlist.description },
    relationships: {
      tracks: { data: playlist.trackIds.map((id) => ({ id, type: 'songs' })) },
      parent: { data: [{ id: folderId, type: 'library-playlist-folders' }] },
    },
  });
  return readFirstId(body) ?? 'unknown';
}

// The page's load and a click may both ask while nothing is ready: they share one attempt.
let musicKitInstanceLoading: Promise<MusicKitInstance> | undefined;

function loadMusicKitInstance(): Promise<MusicKitInstance> {
  musicKitInstanceLoading ??= initMusicKit().finally(() => {
    musicKitInstanceLoading = undefined;
  });
  return musicKitInstanceLoading;
}

async function initMusicKit(): Promise<MusicKitInstance> {
  const token = await loadDeveloperToken();
  const isConfigured = musicKit !== undefined && musicKit.developerToken === token;
  if (isConfigured) {
    return musicKit!.instance;
  }
  const loadedMusicKit = await loadMusicKitScript();
  let instance: MusicKitInstance;
  try {
    instance = await loadedMusicKit.configure({
      developerToken: token,
      app: { name: 'Mezcla', build: '1.0.0' },
    });
  } catch {
    throw new AppleMusicError('unavailable', 'Apple Music did not accept this app.');
  }
  musicKit = { instance, developerToken: token };
  return instance;
}

/** A developer token with time left, from Mezcla's server. It is the only request made there. */
async function loadDeveloperToken(): Promise<string> {
  const isFresh =
    developerToken !== undefined &&
    developerToken.expiresAt - Date.now() > DEVELOPER_TOKEN_MARGIN_MILLISECONDS;
  if (isFresh) {
    return developerToken!.token;
  }
  let response: Response;
  try {
    response = await fetch(routes.playlist.developerToken.href());
  } catch {
    throw new AppleMusicError('unavailable', 'Mezcla could not be reached.');
  }
  if (response.status === 503) {
    throw new AppleMusicError('not_configured', 'Apple Music is not set up on this server yet.');
  }
  const body: unknown = response.ok ? await response.json() : null;
  const isToken =
    isRecord(body) && typeof body.token === 'string' && typeof body.expiresAt === 'number';
  if (!isToken) {
    throw new AppleMusicError('unavailable', 'Mezcla gave no Apple Music developer token.');
  }
  developerToken = { token: body.token as string, expiresAt: body.expiresAt as number };
  return developerToken.token;
}

function loadMusicKitScript(): Promise<MusicKitGlobal> {
  musicKitLoading ??= new Promise<MusicKitGlobal>((resolve, reject) => {
    if (window.MusicKit !== undefined) {
      resolve(window.MusicKit);
      return;
    }
    // MusicKit announces itself with this event once its global is ready.
    document.addEventListener('musickitloaded', () => resolve(window.MusicKit!), { once: true });
    const script = document.createElement('script');
    script.src = MUSICKIT_SCRIPT_URL;
    script.async = true;
    script.addEventListener('error', () => {
      // The next call tries again.
      musicKitLoading = undefined;
      script.remove();
      reject(new AppleMusicError('unavailable', "Apple's MusicKit script could not be loaded."));
    });
    document.head.append(script);
  });
  return musicKitLoading;
}

async function requestUserToken(instance: MusicKitInstance): Promise<string> {
  let userToken: string | undefined;
  try {
    userToken = (await instance.authorize()) ?? instance.musicUserToken;
  } catch {
    userToken = undefined;
  }
  if (userToken === undefined) {
    throw new AppleMusicError(
      'sign_in',
      'Apple Music did not sign you in. It needs an Apple Music subscription, and a browser that lets this page open the sign-in window.',
    );
  }
  return userToken;
}

async function fetchStorefront(token: string, userToken: string): Promise<string> {
  const response = await fetchApi(
    { developerToken: token, userToken },
    new URL('/v1/me/storefront', API_URL),
  );
  const id = response.ok ? readFirstId(await response.json()) : null;
  if (id === null) {
    throw new AppleMusicError('unavailable', 'Apple Music did not say which country you are in.');
  }
  return id;
}

async function findCatalogMatch(
  session: AppleMusicSession,
  term: string,
): Promise<CatalogSong | null> {
  const url = new URL(`/v1/catalog/${encodeURIComponent(session.storefront)}/search`, API_URL);
  url.searchParams.set('term', term);
  url.searchParams.set('types', 'songs');
  url.searchParams.set('limit', String(SEARCH_RESULT_LIMIT));
  let response: Response;
  try {
    response = await fetchApi(session, url);
  } catch (error) {
    // Apple refusing the tokens fails the whole search. One request lost to the network does not.
    const isSessionEnded = error instanceof AppleMusicError && error.kind === 'session_ended';
    if (isSessionEnded) {
      throw error;
    }
    return null;
  }
  if (!response.ok) {
    return null;
  }
  return readCatalogSong(await response.json());
}

/** The first song of a search answer, or null when it has none. */
function readCatalogSong(body: unknown): CatalogSong | null {
  const results = isRecord(body) ? body.results : undefined;
  const songs = isRecord(results) ? results.songs : undefined;
  const data = isRecord(songs) ? songs.data : undefined;
  const first: unknown = Array.isArray(data) ? data[0] : undefined;
  const attributes = isRecord(first) ? first.attributes : undefined;
  const isSong =
    isRecord(first) &&
    typeof first.id === 'string' &&
    isRecord(attributes) &&
    typeof attributes.name === 'string' &&
    typeof attributes.artistName === 'string';
  if (!isSong) {
    return null;
  }
  const song = attributes as Record<string, unknown>;
  const artwork = isRecord(song.artwork) ? readSecureUrl(song.artwork.url) : null;
  const previews: unknown = Array.isArray(song.previews) ? song.previews[0] : undefined;
  return {
    artist: song.artistName as string,
    title: song.name as string,
    isMatched: true,
    appleMusicId: (first as Record<string, unknown>).id as string,
    // The catalog gives the address with the size left to fill in.
    artworkUrl:
      artwork === null
        ? null
        : artwork.replace('{w}', String(ARTWORK_SIZE)).replace('{h}', String(ARTWORK_SIZE)),
    previewUrl: isRecord(previews) ? readSecureUrl(previews.url) : null,
  };
}

/** The id of the visitor's folder named FOLDER_NAME, or null when their library has none. */
async function findFolderId(session: AppleMusicSession): Promise<string | null> {
  let path: string | null = '/v1/me/library/playlist-folders';
  for (let page = 0; page < FOLDER_PAGE_LIMIT && path !== null; page += 1) {
    const response = await fetchApi(session, new URL(path, API_URL));
    // A library with no folders at all.
    const isEmptyLibrary = response.status === 404 && page === 0;
    if (isEmptyLibrary) {
      return null;
    }
    if (!response.ok) {
      throw new AppleMusicError('unavailable', 'Apple Music did not list your playlist folders.');
    }
    const body: unknown = await response.json();
    const data = isRecord(body) ? body.data : undefined;
    const folders: unknown[] = Array.isArray(data) ? data : [];
    const folder = folders.find(isOwnFolder);
    if (folder !== undefined) {
      return (folder as { id: string }).id;
    }
    // Apple gives the next page as a path on its own API.
    const next = isRecord(body) ? body.next : undefined;
    const hasNextPage = typeof next === 'string' && next.startsWith('/v1/me/library/');
    path = hasNextPage ? (next as string) : null;
  }
  return null;
}

function isOwnFolder(folder: unknown): boolean {
  if (!isRecord(folder)) {
    return false;
  }
  const attributes = folder.attributes;
  const name = isRecord(attributes) ? attributes.name : undefined;
  const hasName = typeof name === 'string' && name.toLowerCase() === FOLDER_NAME;
  return hasName && typeof folder.id === 'string';
}

async function createFolder(session: AppleMusicSession): Promise<string> {
  const body = await requestLibrary(session, '/v1/me/library/playlist-folders', {
    attributes: { name: FOLDER_NAME },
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

/** Posts to the visitor's library and returns the answer's JSON. */
async function requestLibrary(
  session: AppleMusicSession,
  path: string,
  body: unknown,
): Promise<unknown> {
  const response = await fetchApi(session, new URL(path, API_URL), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new AppleMusicError(
      'unavailable',
      `Apple Music refused to save (status ${response.status}).`,
    );
  }
  return response.json();
}

/**
 * A request to Apple's API with both tokens. Throws `session_ended` when Apple refuses them, and
 * `unavailable` when Apple cannot be reached.
 */
async function fetchApi(
  session: Pick<AppleMusicSession, 'developerToken' | 'userToken'>,
  url: URL,
  init: RequestInit = {},
): Promise<Response> {
  // The user token goes to Apple and nowhere else, whatever address a caller built.
  if (url.origin !== API_URL) {
    throw new Error(`Refused to send Apple Music tokens to ${url.origin}`);
  }
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...init.headers,
        Authorization: `Bearer ${session.developerToken}`,
        'Music-User-Token': session.userToken,
      },
    });
  } catch {
    throw new AppleMusicError('unavailable', 'Apple Music could not be reached.');
  }
  const isRefused = response.status === 401 || response.status === 403;
  if (isRefused) {
    throw new AppleMusicError('session_ended', 'Apple Music no longer accepts your sign-in.');
  }
  return response;
}

/** The id of the first resource in an answer from Apple's API, or null. */
function readFirstId(body: unknown): string | null {
  const data = isRecord(body) ? body.data : undefined;
  const first: unknown = Array.isArray(data) ? data[0] : undefined;
  const id = isRecord(first) ? first.id : undefined;
  return typeof id === 'string' ? id : null;
}

/** An address from Apple's answer, when it is an https one: it becomes an image or a sound. */
function readSecureUrl(value: unknown): string | null {
  const isSecure = typeof value === 'string' && value.startsWith('https://');
  return isSecure ? (value as string) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
