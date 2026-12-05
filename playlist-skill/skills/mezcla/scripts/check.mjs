#!/usr/bin/env node
import { getConfigDirectory } from './lib/config.mjs';
import { runScript, loadDeveloperToken } from './lib/script.mjs';
import { checkDeveloperToken, checkSignIn } from './lib/sign-in-check.mjs';
import { getUserTokenPath, readUserToken } from './lib/user-token.mjs';

/**
 * Says whether the stored Apple Music sign-in works from a script, and what is known about how
 * long it lasts. Everything it prints is safe to paste: no token is in it.
 *
 *   node check.mjs [--create-folder]
 *
 * `--create-folder` also creates the `mezcla` folder in the library when it has none.
 */

runScript(async () => {
  const configDirectory = getConfigDirectory();
  const developerToken = await loadDeveloperToken(configDirectory);
  const developerTokenCheck = await checkDeveloperToken({ developerToken, fetchApple: fetch });
  console.log(developerTokenCheck.line);
  if (!developerTokenCheck.isAccepted) {
    throw new Error(
      'Apple does not accept the developer token: the Team ID, the Key ID and the key do not go together, or the key has no MusicKit (Media Services) access.',
    );
  }
  const signIn = await readUserToken(configDirectory);
  if (signIn === null) {
    throw new Error(
      `There is no Apple Music sign-in at ${getUserTokenPath(configDirectory)}. Run connect.mjs first.`,
    );
  }
  const result = await checkSignIn({
    session: { developerToken, userToken: signIn.userToken, fetchApple: fetch },
    connectedAt: signIn.connectedAt,
    timestamp: Date.now(),
    shouldCreateFolder: process.argv.includes('--create-folder'),
  });
  console.log(result.lines.join('\n'));
  process.exitCode = result.isWorking ? 0 : 1;
});
