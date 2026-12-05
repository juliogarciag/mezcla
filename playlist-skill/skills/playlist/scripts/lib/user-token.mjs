import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The user's Apple Music sign-in: the Music User Token the sign-in page got from Apple, kept in a
 * file only the user can read, next to the config and outside any repository. It is sent to
 * `api.music.apple.com` and nowhere else, and no script prints it.
 */

const USER_TOKEN_FILE_NAME = 'user-token.json';
// Longer than any token Apple gives, short enough to refuse a body that is not one.
const USER_TOKEN_MAX_LENGTH = 4096;

/** @param {string} configDirectory */
export function getUserTokenPath(configDirectory) {
  return join(configDirectory, USER_TOKEN_FILE_NAME);
}

/**
 * Whether a value could be a Music User Token: one line of printable ASCII.
 * @param {unknown} value
 * @returns {value is string}
 */
export function isUserToken(value) {
  const isText = typeof value === 'string' && value.length <= USER_TOKEN_MAX_LENGTH;
  return isText && /^[\x21-\x7e]+$/.test(value);
}

/**
 * @param {string} configDirectory
 * @param {{ userToken: string, connectedAt: number }} signIn
 *   `connectedAt` is when Apple gave the token, in milliseconds since the epoch: Apple does not
 *   say how long one lasts, so its age is what there is to go by.
 */
export async function writeUserToken(configDirectory, signIn) {
  const userTokenPath = getUserTokenPath(configDirectory);
  await mkdir(configDirectory, { recursive: true, mode: 0o700 });
  // Written to a new file that only the user can read from its first byte, then moved over the
  // old one: the token is never in a file with the old one's mode, or behind a link left there.
  const temporaryPath = `${userTokenPath}.${randomBytes(8).toString('hex')}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(signIn)}\n`, { mode: 0o600, flag: 'wx' });
  try {
    await rename(temporaryPath, userTokenPath);
  } catch (error) {
    // The token is not left behind under a name nobody looks for.
    await rm(temporaryPath, { force: true });
    throw error;
  }
  return userTokenPath;
}

/**
 * The stored sign-in, or null when there is none that can be used.
 * @param {string} configDirectory
 * @returns {Promise<{ userToken: string, connectedAt: number } | null>}
 */
export async function readUserToken(configDirectory) {
  let signIn;
  try {
    signIn = JSON.parse(await readFile(getUserTokenPath(configDirectory), 'utf8'));
  } catch {
    return null;
  }
  const isSignIn =
    typeof signIn === 'object' &&
    signIn !== null &&
    isUserToken(signIn.userToken) &&
    typeof signIn.connectedAt === 'number';
  return isSignIn ? { userToken: signIn.userToken, connectedAt: signIn.connectedAt } : null;
}
