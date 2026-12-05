import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/**
 * The user's own Apple key, which they describe in a folder outside any repository,
 * `~/.config/mezcla/`: `config.jsonc` holds the Team ID and the Key ID, `private-key.p8` the key.
 * A script that finds no config writes both files to fill in, with the instructions as comments.
 * The skill never writes over either once it exists, and no message built here holds a value read
 * from them.
 */

const CONFIG_FILE_NAME = 'config.jsonc';
const PRIVATE_KEY_FILE_NAME = 'private-key.p8';
const TEAM_ID_PLACEHOLDER = 'PASTE_TEAM_ID';
const KEY_ID_PLACEHOLDER = 'PASTE_KEY_ID';
const CONFIG_TEMPLATE = `// Mezcla: your own Apple Music key. Three things to paste, all from
// https://developer.apple.com/account (an Apple Developer Program membership is needed).
// Nothing here leaves this machine but in requests to Apple.
{
  // 1. Your Team ID: 10 capitals and digits, under "Membership details".
  "teamId": "${TEAM_ID_PLACEHOLDER}",

  // 2. The Key ID of a key with "Media Services (MusicKit)" enabled: 10 capitals and digits,
  //    under "Certificates, IDs & Profiles" > "Keys". Create a key there when you have none.
  "keyId": "${KEY_ID_PLACEHOLDER}"

  // 3. The key itself. Apple lets you download it once, as AuthKey_<Key ID>.p8. Open that file
  //    in a text editor and paste all of it, the BEGIN and END lines included, into the empty
  //    file next to this one: ${PRIVATE_KEY_FILE_NAME}
  //
  //    To keep the key somewhere else, say where and leave that file empty:
  // , "privateKeyPath": "~/keys/AuthKey_XXXXXXXXXX.p8"

  // Optional. The page to listen to a list on opens in Safari, which plays Apple's clips. To
  // open it in your default browser instead:
  // , "previewBrowser": "default"
}
`;
// Apple's Team IDs and Key IDs are ten capitals and digits.
const APPLE_ID_PATTERN = /^[A-Z0-9]{10}$/;

/**
 * `missing`: there is no config file. `malformed`: there is one and it cannot be used as it is.
 * `key`: the key file is not there, is empty or is not a private key.
 */
export class ConfigError extends Error {
  /**
   * @param {'missing' | 'malformed' | 'key'} kind
   * @param {string} message
   */
  constructor(kind, message) {
    super(message);
    this.name = 'ConfigError';
    this.kind = kind;
  }
}

/**
 * The folder the config, the key and the stored sign-in live in. `MEZCLA_CONFIG_DIR` moves it.
 * @param {Record<string, string | undefined>} environment
 */
export function getConfigDirectory(environment = process.env) {
  // `||`: a variable set to nothing is not a folder.
  return environment.MEZCLA_CONFIG_DIR || join(homedir(), '.config', 'mezcla');
}

/** @param {string} configDirectory */
function getConfigPath(configDirectory) {
  return join(configDirectory, CONFIG_FILE_NAME);
}

/** @param {string} configDirectory */
function getPrivateKeyPath(configDirectory) {
  return join(configDirectory, PRIVATE_KEY_FILE_NAME);
}

/**
 * The checked config. Throws a ConfigError that says what to fix and where.
 * @param {string} configDirectory
 * @returns {Promise<{ teamId: string, keyId: string, privateKeyPath: string }>}
 */
export async function readConfig(configDirectory) {
  const configPath = getConfigPath(configDirectory);
  let text;
  try {
    text = await readFile(configPath, 'utf8');
  } catch (error) {
    const isMissing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
    if (isMissing) {
      throw new ConfigError('missing', `Mezcla is not set up yet: there is no ${configPath}.`);
    }
    throw new ConfigError('malformed', `${configPath} is there and could not be opened.`);
  }
  let config;
  try {
    // An editor may put a byte-order mark first, which JSON does not take.
    config = JSON.parse(removeComments(text.replace(/^\uFEFF/, '')));
  } catch {
    throw new ConfigError(
      'malformed',
      `${configPath} cannot be read: check its quotes, commas and braces.`,
    );
  }
  const isObject = typeof config === 'object' && config !== null && !Array.isArray(config);
  const problems = isObject ? findConfigProblems(config) : ['it is not a JSON object'];
  if (problems.length > 0) {
    throw new ConfigError(
      'malformed',
      `${configPath} is not filled in yet: ${problems.join('; ')}. Its comments say where to find each.`,
    );
  }
  const hasOwnKeyPath = typeof config.privateKeyPath === 'string';
  return {
    teamId: config.teamId,
    keyId: config.keyId,
    privateKeyPath: hasOwnKeyPath
      ? buildAbsolutePath(config.privateKeyPath, configDirectory)
      : getPrivateKeyPath(configDirectory),
  };
}

/**
 * Which browser the preview page opens in: Safari unless the config says `"previewBrowser":
 * "default"`. It never throws and writes nothing: with no config, or one that cannot be read
 * yet, the page still opens, in Safari. Nothing else of the config is looked at, and the key
 * is not opened.
 * @param {string} configDirectory
 * @returns {Promise<'safari' | 'default'>}
 */
export async function readPreviewBrowser(configDirectory) {
  let config;
  try {
    const text = await readFile(getConfigPath(configDirectory), 'utf8');
    config = JSON.parse(removeComments(text.replace(/^\uFEFF/, '')));
  } catch {
    return 'safari';
  }
  return config?.previewBrowser === 'default' ? 'default' : 'safari';
}

/**
 * Writes the files to fill in, readable by the user only: the config with its instructions, and
 * an empty file to paste the key into. A file that exists is left as it is.
 * @param {string} configDirectory
 * @returns {Promise<{ configPath: string, privateKeyPath: string }>}
 */
export async function writeSetupFiles(configDirectory) {
  const configPath = getConfigPath(configDirectory);
  const privateKeyPath = getPrivateKeyPath(configDirectory);
  await mkdir(configDirectory, { recursive: true, mode: 0o700 });
  await writeNewFile(configPath, CONFIG_TEMPLATE);
  await writeNewFile(privateKeyPath, '');
  return { configPath, privateKeyPath };
}

/**
 * The PEM text of the user's private key. Throws a ConfigError that names the file and never
 * holds what is in it.
 * @param {{ privateKeyPath: string }} config
 */
export async function readPrivateKey(config) {
  let text;
  try {
    text = await readFile(config.privateKeyPath, 'utf8');
  } catch {
    throw new ConfigError(
      'key',
      `The private key file could not be read: ${config.privateKeyPath}`,
    );
  }
  if (text.trim() === '') {
    throw new ConfigError(
      'key',
      `${config.privateKeyPath} is still empty: paste all of the .p8 file Apple gave you into it, the BEGIN and END lines included.`,
    );
  }
  const isPrivateKey = text.includes('-----BEGIN PRIVATE KEY-----');
  if (!isPrivateKey) {
    throw new ConfigError(
      'key',
      `${config.privateKeyPath} is not a .p8 private key: it has no "BEGIN PRIVATE KEY" line.`,
    );
  }
  return text;
}

/**
 * JSON with comments made plain JSON: `//` and block comments go, and so does a comma before a
 * closing brace or bracket. What is inside a string is kept as it is.
 * @param {string} text
 */
function removeComments(text) {
  let json = '';
  let position = 0;
  while (position < text.length) {
    const character = text[position];
    const pair = text.slice(position, position + 2);
    if (character === '"') {
      const end = findStringEnd(text, position);
      json += text.slice(position, end);
      position = end;
    } else if (pair === '//') {
      const lineEnd = text.indexOf('\n', position);
      position = lineEnd === -1 ? text.length : lineEnd;
    } else if (pair === '/*') {
      const commentEnd = text.indexOf('*/', position + 2);
      position = commentEnd === -1 ? text.length : commentEnd + 2;
    } else {
      const isClosing = character === '}' || character === ']';
      json = isClosing ? json.replace(/,\s*$/, '') : json;
      json += character;
      position += 1;
    }
  }
  return json;
}

/**
 * The position after the closing quote of the string that opens at `start`.
 * @param {string} text
 * @param {number} start
 */
function findStringEnd(text, start) {
  let position = start + 1;
  while (position < text.length && text[position] !== '"') {
    // A backslash takes the next character with it, a quote included.
    position += text[position] === '\\' ? 2 : 1;
  }
  return Math.min(position + 1, text.length);
}

/**
 * @param {string} path
 * @param {string} content
 */
async function writeNewFile(path, content) {
  try {
    // `wx` fails when the file exists: what someone filled in is never replaced.
    await writeFile(path, content, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    const isThere = error instanceof Error && 'code' in error && error.code === 'EEXIST';
    if (!isThere) {
      throw error;
    }
  }
}

/** @param {Record<string, unknown>} config */
function findConfigProblems(config) {
  const problems = [];
  if (config.teamId === TEAM_ID_PLACEHOLDER) {
    problems.push('"teamId" still holds the placeholder');
  } else if (!isAppleId(config.teamId)) {
    problems.push('"teamId" is not 10 capitals and digits');
  }
  if (config.keyId === KEY_ID_PLACEHOLDER) {
    problems.push('"keyId" still holds the placeholder');
  } else if (!isAppleId(config.keyId)) {
    problems.push('"keyId" is not 10 capitals and digits');
  }
  const isKeyPathUsable =
    config.privateKeyPath === undefined || isFilledText(config.privateKeyPath);
  if (!isKeyPathUsable) {
    problems.push('"privateKeyPath" is not a path');
  }
  return problems;
}

/** @param {unknown} value */
function isAppleId(value) {
  return typeof value === 'string' && APPLE_ID_PATTERN.test(value);
}

/** @param {unknown} value */
function isFilledText(value) {
  return typeof value === 'string' && value !== '';
}

/**
 * A path as the config gives it, made absolute: `~` is the home folder, and a path that starts
 * nowhere starts at the config's folder, wherever a script is run from.
 * @param {string} path
 * @param {string} configDirectory
 */
function buildAbsolutePath(path, configDirectory) {
  const isInHome = path === '~' || path.startsWith('~/');
  if (isInHome) {
    return join(homedir(), path.slice(1));
  }
  return isAbsolute(path) ? path : join(configDirectory, path);
}

export const __testing__ = { getConfigPath, getPrivateKeyPath };
