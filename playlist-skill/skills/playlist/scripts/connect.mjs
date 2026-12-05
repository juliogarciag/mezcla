#!/usr/bin/env node
import { execFile } from 'node:child_process';

import { getConfigDirectory } from './lib/config.mjs';
import { startConnectServer } from './lib/connect-server.mjs';
import { runScript, loadDeveloperToken } from './lib/script.mjs';
import { writeUserToken } from './lib/user-token.mjs';

/**
 * Connects Apple Music, once: opens a sign-in page in Safari and stores what Apple gives.
 *
 *   node connect.mjs [--port <n>] [--no-open]
 *
 * Prints where the sign-in was stored, never the token.
 */

// One port, so the browser sees the same site each time and remembers its sign-in for it.
const DEFAULT_PORT = 8791;
const SIGN_IN_TIMEOUT_MILLISECONDS = 10 * 60 * 1000;

async function runConnect() {
  const configDirectory = getConfigDirectory();
  const developerToken = await loadDeveloperToken(configDirectory);
  let storedPath = '';
  let tokenLength = 0;
  const server = await startConnectServer({
    developerToken,
    port: readPort(process.argv),
    saveUserToken: async (userToken) => {
      tokenLength = userToken.length;
      storedPath = await writeUserToken(configDirectory, { userToken, connectedAt: Date.now() });
    },
    handleProblem: (message) => console.error(`The sign-in page says: ${message}`),
  });
  console.log(`Sign-in page: ${server.url}`);
  const shouldOpen = !process.argv.includes('--no-open');
  if (shouldOpen) {
    execFile('open', ['-a', 'Safari', server.url], (error) => {
      if (error !== null) {
        console.error('Safari did not open. Open the address above in Safari yourself.');
      }
    });
  }
  console.log('Waiting for you to click "Connect Apple Music" and sign in (Ctrl+C gives up)...');
  const timeout = setTimeout(() => {
    console.error('Nobody signed in for 10 minutes. Nothing was stored.');
    process.exit(1);
  }, SIGN_IN_TIMEOUT_MILLISECONDS);
  await server.signedIn;
  clearTimeout(timeout);
  await server.stop();
  console.log(
    `Apple signed you in. The sign-in (a token of ${tokenLength} characters) is stored in ${storedPath}, readable by you only.`,
  );
}

/** @param {string[]} argv */
function readPort(argv) {
  const position = argv.indexOf('--port');
  const port = position === -1 ? DEFAULT_PORT : Number(argv[position + 1]);
  const isPort = Number.isInteger(port) && port > 0 && port < 65536;
  if (!isPort) {
    throw new Error('--port takes a number between 1 and 65535.');
  }
  return port;
}

runScript(runConnect);
