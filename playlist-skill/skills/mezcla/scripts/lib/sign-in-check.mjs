import { fetchAppleMusic, readAppleErrors, readFirstId } from './apple-music-api.mjs';

/**
 * Whether the stored sign-in works on Apple's API from a script, and what there is to know about
 * how long it lasts. Every line it reports is safe to paste anywhere: statuses, counts, dates and
 * Apple's own error text, never a token.
 */

const API_URL = 'https://api.music.apple.com';
const FOLDER_NAME = 'mezcla';
const MILLISECONDS_IN_DAY = 24 * 60 * 60 * 1000;

/**
 * @param {object} options
 * @param {import('./apple-music-api.mjs').AppleMusicSession} options.session
 * @param {number} options.connectedAt When the sign-in was stored, in milliseconds.
 * @param {number} options.timestamp Now, in milliseconds.
 * @param {boolean} options.shouldCreateFolder Whether to create the `mezcla` folder when missing.
 * @returns {Promise<{ isWorking: boolean, lines: string[] }>}
 */
export async function checkSignIn(options) {
  const session = options.session;
  const lines = [summarizeTokenAge(options), summarizeTokenShape(session.userToken)];

  const storefront = await requestApple(session, 'GET', '/v1/me/storefront');
  const storefrontId = readFirstId(storefront.body);
  lines.push(`${storefront.line} (storefront: ${storefrontId ?? 'none'})`);
  if (storefrontId === null) {
    lines.push('The sign-in does not work from a script: Apple gave no storefront for it.');
    return { isWorking: false, lines };
  }

  const search = await requestApple(
    session,
    'GET',
    `/v1/catalog/${encodeURIComponent(storefrontId)}/search?term=Billie+Jean+Michael+Jackson&types=songs&limit=1`,
  );
  const song = search.body?.results?.songs?.data?.[0]?.attributes;
  const songText = song === undefined ? 'no song' : `${song.name} by ${song.artistName}`;
  lines.push(`${search.line} (first result: ${songText})`);

  const playlists = await requestApple(session, 'GET', '/v1/me/library/playlists?limit=1');
  lines.push(playlists.line);

  // How a library's folders are listed is not in Apple's reference: these say what it answers.
  const folders = await requestApple(session, 'GET', '/v1/me/library/playlist-folders');
  lines.push(`${folders.line} (${summarizeFolders(folders.body)})`);
  const root = await requestApple(
    session,
    'GET',
    '/v1/me/library/playlist-folders?filter[identity]=playlistsroot',
  );
  const rootId = readFirstId(root.body);
  lines.push(`${root.line} (root folder: ${rootId === null ? 'none' : 'found'})`);
  let hasFolder = hasOwnFolder(folders.body);
  if (rootId !== null) {
    const children = await requestApple(
      session,
      'GET',
      `/v1/me/library/playlist-folders/${encodeURIComponent(rootId)}/children`,
    );
    lines.push(`${children.line} (${summarizeFolders(children.body)})`);
    hasFolder ||= hasOwnFolder(children.body);
  }

  const shouldCreate = options.shouldCreateFolder && !hasFolder;
  if (shouldCreate) {
    const created = await requestApple(session, 'POST', '/v1/me/library/playlist-folders', {
      attributes: { name: FOLDER_NAME },
    });
    const createdId = readFirstId(created.body);
    lines.push(`${created.line} (folder ${createdId === null ? 'not created' : 'created'})`);
  }
  const isSkipped = options.shouldCreateFolder && hasFolder;
  if (isSkipped) {
    lines.push(`The library already has a ${FOLDER_NAME} folder: nothing was created.`);
  }

  const isWorking = storefront.isOk && search.isOk && playlists.isOk;
  lines.push(
    isWorking
      ? 'The sign-in works from a script: Apple answered the catalog and the library.'
      : 'The sign-in does not fully work from a script: see the statuses above.',
  );
  return { isWorking, lines };
}

/**
 * Whether Apple accepts the developer token by itself, on a request that needs no sign-in. A
 * refusal here means the Team ID, the Key ID or the key is not one Apple takes for MusicKit, and
 * no sign-in can work until it does.
 * @param {{ developerToken: string, fetchApple: typeof fetch }} options
 * @returns {Promise<{ isAccepted: boolean, line: string }>}
 */
export async function checkDeveloperToken(options) {
  const name = 'GET /v1/storefronts/us with the developer token alone';
  let response;
  try {
    response = await options.fetchApple(new URL('/v1/storefronts/us', API_URL), {
      headers: { Authorization: `Bearer ${options.developerToken}` },
    });
  } catch {
    return { isAccepted: false, line: `${name} → Apple could not be reached` };
  }
  const errors = response.ok ? '' : await readAppleErrors(response);
  const errorText = errors === '' ? '' : `: ${errors}`;
  return { isAccepted: response.ok, line: `${name} → ${response.status}${errorText}` };
}

/**
 * One request to Apple and the line that reports it.
 * @param {import('./apple-music-api.mjs').AppleMusicSession} session
 * @param {'GET' | 'POST'} method
 * @param {string} path
 * @param {unknown} [body]
 * @returns {Promise<{ isOk: boolean, line: string, body: any }>}
 */
async function requestApple(session, method, path, body) {
  // The path without its query: enough to say which request, and short.
  const name = `${method} ${path.split('?')[0]}${path.includes('?') ? '?…' : ''}`;
  let response;
  try {
    response = await fetchAppleMusic(session, path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    return { isOk: false, line: `${name} → Apple could not be reached`, body: null };
  }
  if (!response.ok) {
    const errors = await readAppleErrors(response);
    const errorText = errors === '' ? '' : `: ${errors}`;
    return { isOk: false, line: `${name} → ${response.status}${errorText}`, body: null };
  }
  let answer = null;
  try {
    answer = await response.json();
  } catch {
    // An answer with no JSON in it has nothing to read: the status is reported as it is.
  }
  return { isOk: true, line: `${name} → ${response.status}`, body: answer };
}

/** @param {{ connectedAt: number, timestamp: number }} options */
function summarizeTokenAge(options) {
  const days = (options.timestamp - options.connectedAt) / MILLISECONDS_IN_DAY;
  const connectedDate = new Date(options.connectedAt).toISOString();
  return `Signed in ${days.toFixed(1)} days ago (${connectedDate}).`;
}

/**
 * What the token says about its own end, when it says anything: a JWT carries `exp`.
 * @param {string} userToken
 */
function summarizeTokenShape(userToken) {
  const parts = userToken.split('.');
  const size = `${userToken.length} characters`;
  if (parts.length !== 3) {
    return `The token is opaque (${size}, not a JWT): it does not say when it ends.`;
  }
  let claims;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return `The token has three parts and its middle is not JSON (${size}): it does not say when it ends.`;
  }
  const hasEnd = typeof claims?.exp === 'number';
  if (!hasEnd) {
    return `The token is a JWT with no "exp" claim (${size}): it does not say when it ends.`;
  }
  const issued = typeof claims.iat === 'number' ? new Date(claims.iat * 1000).toISOString() : '?';
  return `The token is a JWT (${size}): issued ${issued}, ends ${new Date(claims.exp * 1000).toISOString()}.`;
}

/** @param {any} body */
function summarizeFolders(body) {
  const folders = Array.isArray(body?.data) ? body.data : null;
  if (folders === null) {
    return 'no list';
  }
  return `${folders.length} listed, ${FOLDER_NAME} ${hasOwnFolder(body) ? 'among them' : 'not among them'}`;
}

/** @param {any} body */
function hasOwnFolder(body) {
  const folders = Array.isArray(body?.data) ? body.data : [];
  return folders.some((folder) => {
    const name = folder?.attributes?.name;
    return typeof name === 'string' && name.toLowerCase() === FOLDER_NAME;
  });
}
