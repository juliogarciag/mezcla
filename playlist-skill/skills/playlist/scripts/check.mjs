#!/usr/bin/env node
import { getConfigDirectory } from './lib/config.mjs';
import { loadDeveloperToken, loadSession, runScript } from './lib/script.mjs';
import { checkDeveloperToken, checkSignIn } from './lib/sign-in-check.mjs';

/**
 * Says whether Apple accepts the key and the stored sign-in from a script. It changes nothing at
 * Apple, and everything it prints is safe to paste: no token is in it.
 *
 *   node check.mjs
 */

runScript(async () => {
  const configDirectory = getConfigDirectory();
  const developerToken = await loadDeveloperToken(configDirectory);
  const developerTokenCheck = await checkDeveloperToken({ developerToken, fetchApple: fetch });
  console.log(developerTokenCheck.line);
  if (developerTokenCheck.isRefused) {
    throw new Error(
      'Apple does not accept the developer token: the Team ID, the Key ID and the key do not go together, or the key has no MusicKit (Media Services) access.',
    );
  }
  if (!developerTokenCheck.isAccepted) {
    throw new Error('That says nothing about the key: try again in a while.');
  }
  const session = await loadSession(configDirectory);
  const result = await checkSignIn({
    session,
    connectedAt: session.connectedAt,
    timestamp: Date.now(),
  });
  console.log(result.lines.join('\n'));
  process.exitCode = result.isWorking ? 0 : 1;
});
