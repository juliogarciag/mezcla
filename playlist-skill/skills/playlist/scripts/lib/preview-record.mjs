import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Where a preview server is: its port, the key a list has to come with proof of, and the id that
 * tells it from a server that had the port before. Each playlist has a server of its own, and each
 * server a record of its own, named by its port. The server writes it when it starts and
 * `preview.mjs` reads it to send the next list. The records are files in a folder of their own
 * under the system's temporary folder, all readable by the user only, and never inside the config
 * folder or the skill's own folder.
 */

const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SERVER_ID_PATTERN = /^[0-9a-f]{8}$/;
const PAGE_PATTERN = /^([1-9]\d{3,4})-([0-9a-f]{8})$/;
const PORT_MIN = 1024;
const PORT_MAX = 65535;

/**
 * @typedef {object} PreviewRecord
 * @property {number} port
 * @property {string} key What a request to the server has to prove. It is never printed or sent.
 * @property {string} id What tells this server from another that had the port. It is no secret.
 *
 * @typedef {object} PreviewPage What a session names its server by: `<port>-<id>`, read.
 * @property {number} port
 * @property {string} id
 */

/**
 * The folder the record lives in, made when it is not there. Refuses a temporary folder that is
 * one of `keptOutDirectories` or inside one, by whatever links either is reached, and a folder of
 * that name that is somebody else's or that others can read: on a machine whose temporary folder
 * is shared, another user could have made it first.
 * @param {object} options
 * @param {string} options.temporaryDirectory
 * @param {string[]} options.keptOutDirectories
 * @param {number | null} options.userId Whose folder it has to be; null where there are no users.
 * @returns {Promise<string>}
 */
export async function openRecordDirectory(options) {
  let temporaryDirectory;
  try {
    temporaryDirectory = await realpath(options.temporaryDirectory);
  } catch {
    throw new Error(buildFolderProblem(options.temporaryDirectory, 'cannot be found'));
  }
  const keptOutDirectories = await Promise.all(options.keptOutDirectories.map(findRealPath));
  const isKeptOut = keptOutDirectories.some((directory) => isInside(temporaryDirectory, directory));
  if (isKeptOut) {
    throw new Error(
      buildFolderProblem(
        options.temporaryDirectory,
        "is inside the skill's own folder or its config folder, and the preview keeps nothing there",
      ),
    );
  }
  const owner = options.userId === null ? 'user' : String(options.userId);
  const directory = join(temporaryDirectory, `mezcla-preview-${owner}`);
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    const isThere = error instanceof Error && 'code' in error && error.code === 'EEXIST';
    if (!isThere) {
      throw new Error(buildFolderProblem(options.temporaryDirectory, 'cannot be written to'), {
        cause: error,
      });
    }
  }
  // Not followed: a link left under that name is refused, wherever it leads.
  const status = await lstat(directory);
  const isOwn = options.userId === null || status.uid === options.userId;
  const isPrivate = (status.mode & 0o077) === 0;
  const isSafe = status.isDirectory() && isOwn && isPrivate;
  if (!isSafe) {
    throw new Error(
      `${directory} is not a folder of yours that only you can read. Remove it, or set TMPDIR to another folder.`,
    );
  }
  return directory;
}

/**
 * The record of the server on a port, or null when there is none that can be used. A record that
 * names another port than the one its file is named for is none.
 * @param {string} recordDirectory
 * @param {number} port
 * @returns {Promise<PreviewRecord | null>}
 */
export async function readPreviewRecord(recordDirectory, port) {
  if (!isPreviewPort(port)) {
    return null;
  }
  let record;
  try {
    record = JSON.parse(await readFile(join(recordDirectory, buildRecordFileName(port)), 'utf8'));
  } catch {
    return null;
  }
  const isRecord =
    typeof record === 'object' &&
    record !== null &&
    record.port === port &&
    isPreviewKey(record.key) &&
    isServerId(record.id);
  return isRecord ? { port, key: record.key, id: record.id } : null;
}

/**
 * The record of the server a session names, or null when that server is gone: no record of its
 * port, or the record of another server that took the port since.
 * @param {string} recordDirectory
 * @param {PreviewPage} page
 * @returns {Promise<PreviewRecord | null>}
 */
export async function findPageRecord(recordDirectory, page) {
  const record = await readPreviewRecord(recordDirectory, page.port);
  const isPageServer = record !== null && record.id === page.id;
  return isPageServer ? record : null;
}

/**
 * Writes a server's record over the one of its port, which was a server that is gone: the port
 * is the new server's.
 * @param {string} recordDirectory
 * @param {PreviewRecord} record
 */
export async function writePreviewRecord(recordDirectory, record) {
  if (!isPreviewPort(record.port)) {
    throw new Error('A preview server is recorded by the port it listens on.');
  }
  const recordPath = join(recordDirectory, buildRecordFileName(record.port));
  // Written to a new file that only the user can read from its first byte, then moved over the
  // old one: a reader finds the old record or the new one, never half of either.
  const temporaryPath = `${recordPath}.${randomBytes(8).toString('hex')}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'wx' });
  try {
    await rename(temporaryPath, recordPath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

/**
 * A new key for a server to ask proof of with every request: 32 random bytes.
 * @returns {string}
 */
export function makePreviewKey() {
  return randomBytes(32).toString('base64url');
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
export function isPreviewKey(value) {
  return typeof value === 'string' && KEY_PATTERN.test(value);
}

/**
 * A new id for a server: 4 random bytes, as 8 characters. It is printed, and proves nothing.
 * @returns {string}
 */
export function makeServerId() {
  return randomBytes(4).toString('hex');
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
export function isServerId(value) {
  return typeof value === 'string' && SERVER_ID_PATTERN.test(value);
}

/**
 * What a session names a server by, as `preview.mjs` prints it and takes it back.
 * @param {{ port: number, id: string }} record
 * @returns {string}
 */
export function buildPageName(record) {
  return `${record.port}-${record.id}`;
}

/**
 * The port and the id a page's name holds, or null when the text is no such name.
 * @param {string | undefined} text
 * @returns {PreviewPage | null}
 */
export function readPageName(text) {
  const parts = PAGE_PATTERN.exec(text ?? '');
  if (parts === null) {
    return null;
  }
  const port = Number(parts[1]);
  return isPreviewPort(port) ? { port, id: parts[2] ?? '' } : null;
}

/**
 * A port a preview server can listen and be recorded on: one any program may take.
 * @param {unknown} value
 * @returns {value is number}
 */
export function isPreviewPort(value) {
  const isNumber = typeof value === 'number' && Number.isInteger(value);
  return isNumber && value >= PORT_MIN && value <= PORT_MAX;
}

/**
 * The name of a port's record. The port is a checked number: nothing given on a command line
 * reaches a path but through it.
 * @param {number} port
 */
function buildRecordFileName(port) {
  return `server-${port}.json`;
}

/**
 * @param {string} directory
 * @param {string} problem
 */
function buildFolderProblem(directory, problem) {
  return `The temporary folder ${directory} ${problem}. Set TMPDIR to another folder.`;
}

/**
 * A path with every link in it followed, as far as the path exists: the rest is kept as written.
 * A config folder that is not there yet is still found through a linked `~/.config`.
 * @param {string} path
 * @returns {Promise<string>}
 */
async function findRealPath(path) {
  const absolutePath = resolve(path);
  try {
    return await realpath(absolutePath);
  } catch {
    const parent = dirname(absolutePath);
    const isRoot = parent === absolutePath;
    return isRoot ? absolutePath : join(await findRealPath(parent), basename(absolutePath));
  }
}

/**
 * Whether a path is a folder or something in it.
 * @param {string} path
 * @param {string} directory
 */
function isInside(path, directory) {
  const route = relative(directory, path);
  const isOutside = route === '..' || route.startsWith(`..${sep}`) || isAbsolute(route);
  return !isOutside;
}
