import {
  ConfigError,
  getConfigDirectory,
  readConfig,
  readPrivateKey,
  writeConfigTemplate,
} from './config.mjs';
import { buildDeveloperToken } from './developer-token.mjs';

/**
 * What every script starts and ends with: a developer token signed from the user's config, and
 * failures told in one line, with a config to fill in written when there is none.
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
      const configPath = await writeConfigTemplate(getConfigDirectory());
      console.error(`\nA config to fill in was written to ${configPath}.`);
    }
    process.exit(1);
  }
}
