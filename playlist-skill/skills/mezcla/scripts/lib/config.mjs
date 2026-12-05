import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * The user's own Apple key, which they describe in a file outside any repository:
 * `~/.config/mezcla/config.json`. The skill reads it, never writes it once it exists, and no
 * message built here holds a value read from it or from the key file.
 */

const CONFIG_FILE_NAME = 'config.json';
const CONFIG_TEMPLATE = {
  teamId: 'YOUR_TEAM_ID',
  keyId: 'YOUR_KEY_ID',
  privateKeyPath: '~/path/to/AuthKey_XXXXXXXXXX.p8',
};
// Apple's Team IDs and Key IDs are ten capitals and digits.
const APPLE_ID_PATTERN = /^[A-Z0-9]{10}$/;
const CONFIG_FIELDS_HELP = [
  '  "teamId": the 10-character Team ID of your Apple developer account (Membership details)',
  '  "keyId": the 10-character Key ID of a key with MusicKit enabled (Certificates, IDs & Profiles > Keys)',
  '  "privateKeyPath": where the .p8 file Apple gave you for that key is, outside any repository',
].join('\n');

/**
 * `missing`: there is no config file. `malformed`: there is one and it cannot be used as it is.
 * `key`: the file it points to is not there or is not a private key.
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
 * The folder the config and the stored sign-in live in. `MEZCLA_CONFIG_DIR` moves it.
 * @param {Record<string, string | undefined>} environment
 */
export function getConfigDirectory(environment = process.env) {
  return environment.MEZCLA_CONFIG_DIR ?? join(homedir(), '.config', 'mezcla');
}

/** @param {string} configDirectory */
export function getConfigPath(configDirectory) {
  return join(configDirectory, CONFIG_FILE_NAME);
}

/**
 * The checked config. Throws a ConfigError that says what to fill in.
 * @param {string} configDirectory
 * @returns {Promise<{ teamId: string, keyId: string, privateKeyPath: string }>}
 */
export async function readConfig(configDirectory) {
  const configPath = getConfigPath(configDirectory);
  let text;
  try {
    text = await readFile(configPath, 'utf8');
  } catch {
    throw new ConfigError(
      'missing',
      `There is no config at ${configPath}. It needs:\n${CONFIG_FIELDS_HELP}`,
    );
  }
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    throw new ConfigError(
      'malformed',
      `${configPath} is not valid JSON. It needs:\n${CONFIG_FIELDS_HELP}`,
    );
  }
  const isObject = typeof config === 'object' && config !== null;
  const problems = isObject ? findConfigProblems(config) : ['it is not a JSON object'];
  if (problems.length > 0) {
    throw new ConfigError(
      'malformed',
      `${configPath} cannot be used: ${problems.join('; ')}. It needs:\n${CONFIG_FIELDS_HELP}`,
    );
  }
  return {
    teamId: config.teamId,
    keyId: config.keyId,
    privateKeyPath: buildAbsolutePath(config.privateKeyPath),
  };
}

/**
 * Writes a config to fill in, readable by the user only, when there is none. Returns its path.
 * @param {string} configDirectory
 */
export async function writeConfigTemplate(configDirectory) {
  const configPath = getConfigPath(configDirectory);
  await mkdir(configDirectory, { recursive: true, mode: 0o700 });
  // `wx` fails when the file exists: a config someone filled in is never replaced.
  await writeFile(configPath, `${JSON.stringify(CONFIG_TEMPLATE, null, 2)}\n`, {
    mode: 0o600,
    flag: 'wx',
  });
  return configPath;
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
      `The private key file could not be read: ${config.privateKeyPath} ("privateKeyPath" in the config).`,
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

/** @param {Record<string, unknown>} config */
function findConfigProblems(config) {
  const problems = [];
  const isTemplate =
    config.teamId === CONFIG_TEMPLATE.teamId || config.keyId === CONFIG_TEMPLATE.keyId;
  if (isTemplate) {
    return ['it still holds the placeholders'];
  }
  if (!isAppleId(config.teamId)) {
    problems.push('"teamId" is not 10 capitals and digits');
  }
  if (!isAppleId(config.keyId)) {
    problems.push('"keyId" is not 10 capitals and digits');
  }
  const hasKeyPath = typeof config.privateKeyPath === 'string' && config.privateKeyPath !== '';
  if (!hasKeyPath) {
    problems.push('"privateKeyPath" is missing');
  }
  return problems;
}

/** @param {unknown} value */
function isAppleId(value) {
  return typeof value === 'string' && APPLE_ID_PATTERN.test(value);
}

/** @param {string} path */
function buildAbsolutePath(path) {
  const isInHome = path === '~' || path.startsWith('~/');
  return isInHome ? join(homedir(), path.slice(1)) : path;
}
