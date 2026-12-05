import {
  ConfigError,
  getConfigDirectory,
  readConfig,
  readPrivateKey,
  writeSetupFiles,
} from './config.mjs';
import { buildDeveloperToken } from './developer-token.mjs';

/**
 * What every script starts and ends with: a developer token signed from the user's config, and
 * failures told in words, with the files to fill in written when there is no config.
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
      const files = await writeSetupFiles(getConfigDirectory());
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
    process.exit(1);
  }
}
