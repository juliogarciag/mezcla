import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Where the preview server is: its port, and the key a list has to come with proof of. The
 * server writes this when it starts and `preview.mjs` reads it to send the next list, so the two
 * find each other with nothing printed. It is one file in a folder of its own under the system's
 * temporary folder, both readable by the user only, and never inside the config folder or the
 * skill's own folder.
 */

const RECORD_FILE_NAME = 'server.json';
const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * @typedef {object} PreviewRecord
 * @property {number} port
 * @property {string} key What a request to the server has to prove. It is never printed or sent.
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
 * The record, or null when there is none that can be used.
 * @param {string} recordDirectory
 * @returns {Promise<PreviewRecord | null>}
 */
export async function readPreviewRecord(recordDirectory) {
  let record;
  try {
    record = JSON.parse(await readFile(join(recordDirectory, RECORD_FILE_NAME), 'utf8'));
  } catch {
    return null;
  }
  const isRecord =
    typeof record === 'object' &&
    record !== null &&
    isPort(record.port) &&
    isPreviewKey(record.key);
  return isRecord ? { port: record.port, key: record.key } : null;
}

/**
 * @param {string} recordDirectory
 * @param {PreviewRecord} record
 */
export async function writePreviewRecord(recordDirectory, record) {
  const recordPath = join(recordDirectory, RECORD_FILE_NAME);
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
 * @param {unknown} value
 * @returns {value is number}
 */
function isPort(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value < 65536;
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
