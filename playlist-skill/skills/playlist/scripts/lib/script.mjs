import {
  ConfigError,
  getConfigDirectory,
  readConfig,
  readPrivateKey,
  writeSetupFiles,
} from './config.mjs';
import { buildDeveloperToken } from './developer-token.mjs';
import { getUserTokenPath, readUserToken } from './user-token.mjs';

/**
 * What the scripts share: a developer token signed from the user's config for those that talk to
 * Apple, the input piped to a script, and failures told in words, with the files to fill in
 * written when there is no config.
 */

/**
 * A developer token signed now from the user's own key.
 * @param {string} configDirectory
 */
export async function loadDeveloperToken(configDirectory) {
  const config = await readConfig(configDirectory);
  return buildDeveloperToken({
    teamId: config.teamId,
    keyId: config.keyId,
    privateKey: await readPrivateKey(config),
    timestamp: Date.now(),
  });
}

/**
 * What requests to Apple need: a developer token signed now, and the stored sign-in. Throws when
 * nobody has signed in yet.
 * @param {string} configDirectory
 * @returns {Promise<import('./apple-music-api.mjs').AppleMusicSession & { connectedAt: number }>}
 */
export async function loadSession(configDirectory) {
  const developerToken = await loadDeveloperToken(configDirectory);
  const signIn = await readUserToken(configDirectory);
  if (signIn === null) {
    throw new Error(
      `There is no Apple Music sign-in at ${getUserTokenPath(configDirectory)}. Run connect.mjs first.`,
    );
  }
  return {
    developerToken,
    userToken: signIn.userToken,
    connectedAt: signIn.connectedAt,
    fetchApple: fetch,
  };
}

/**
 * A script's input: what is piped to it. Nothing is read from a path, so a script reads no file
 * but the ones in the config folder.
 */
export async function readInput() {
  if (process.stdin.isTTY) {
    throw new Error('Pipe the JSON in: nothing was given on standard input.');
  }
  let text = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    text += chunk;
  }
  return text;
}

/**
 * Runs a script's work and ends the process with its failure, in words and with no stack: a
 * stack is noise to the person who has a config to fix.
 * @param {() => Promise<void>} runWork
 */
export async function runScript(runWork) {
  try {
    await runWork();
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Something failed.');
    const isConfigMissing = error instanceof ConfigError && error.kind === 'missing';
    if (isConfigMissing) {
      await showSetup();
    }
    process.exit(1);
  }
}

/** Creates the files to fill in and says what goes in each. */
async function showSetup() {
  let files;
  try {
    files = await writeSetupFiles(getConfigDirectory());
  } catch {
    console.error(`\nThe folder ${getConfigDirectory()} could not be created or written to.`);
    return;
  }
  console.error(
    [
      '',
      'Two files to fill in were created for you:',
      `  1. ${files.configPath}`,
      '     Paste your Team ID and your Key ID. Its comments say where to find them.',
      `  2. ${files.privateKeyPath}`,
      '     Paste the contents of the .p8 file Apple gave you for that key.',
      '',
      'To open both in TextEdit:',
      `  open -e "${files.configPath}" "${files.privateKeyPath}"`,
      '',
      'Then run this command again.',
    ].join('\n'),
  );
}
