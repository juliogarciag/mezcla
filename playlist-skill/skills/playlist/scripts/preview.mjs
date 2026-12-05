#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { getConfigDirectory, readPreviewBrowser } from './lib/config.mjs';
import { readPreview } from './lib/preview-list.mjs';
import { openRecordDirectory } from './lib/preview-record.mjs';
import { CONNECT_PORT } from './lib/connect-server.mjs';
import {
  IDLE_SECONDS,
  openPreviewPage,
  PREVIEW_PORT,
  showPreview,
  startServerProcess,
  stopPreview,
} from './lib/preview-session.mjs';
import { readInput, runScript } from './lib/script.mjs';

/**
 * Shows a matched list on the preview page, one card a song with its clip to play. The page is
 * served by a small server on this machine that this script starts when none runs; the page that
 * is open changes in place.
 *
 *   echo '{ "name": "...", "songs": [...] }' | node preview.mjs [--no-open]
 *   node preview.mjs --stop
 *
 * Input, on standard input: { "name", "songs" }, each song as search.mjs printed it. Output, as
 * JSON: where the page is, how many songs have a clip, and whether the server was started and
 * the page opened. `--port <n>` asks for another port than 8792 and `--idle-seconds <n>` for a
 * shorter wait than 30 minutes before the server stops by itself. Of the config it reads one
 * setting, which browser the page opens in, and neither the key nor the sign-in; it asks Apple
 * nothing and changes nothing in the library.
 */

const USAGE =
  'preview.mjs takes --no-open, --stop, --port <n> and --idle-seconds <n>: the list goes on standard input.';

runScript(async () => {
  const options = readOptions(process.argv.slice(2));
  const recordDirectory = await openRecordDirectory({
    temporaryDirectory: tmpdir(),
    keptOutDirectories: [getConfigDirectory(), fileURLToPath(new URL('../../..', import.meta.url))],
    userId: process.getuid?.() ?? null,
  });
  if (options.shouldStop) {
    console.log(JSON.stringify(await stopPreview(recordDirectory), null, 2));
    return;
  }
  const preview = readPreview(await readInput());
  const browser = await readPreviewBrowser(getConfigDirectory());
  const report = await showPreview(preview, {
    recordDirectory,
    port: options.port,
    idleSeconds: options.idleSeconds,
    shouldOpen: options.shouldOpen,
    startServerProcess,
    openPage: (pageUrl) =>
      openPreviewPage(pageUrl, {
        platform: process.platform,
        browser,
        runFile: execFile,
      }),
    wait,
  });
  console.log(JSON.stringify(report, null, 2));
});

/**
 * @param {string[]} args
 * @returns {{ shouldOpen: boolean, shouldStop: boolean, port: number, idleSeconds: number }}
 */
function readOptions(args) {
  const options = {
    shouldOpen: true,
    shouldStop: false,
    port: PREVIEW_PORT,
    idleSeconds: IDLE_SECONDS,
  };
  for (let position = 0; position < args.length; position += 1) {
    const option = args[position];
    if (option === '--no-open') {
      options.shouldOpen = false;
    } else if (option === '--stop') {
      options.shouldStop = true;
    } else if (option === '--port') {
      position += 1;
      options.port = readPort(args[position]);
    } else if (option === '--idle-seconds') {
      position += 1;
      // Shorter than the usual wait, never longer: a server is not left running for a day.
      options.idleSeconds = readNumber(args[position], { min: 1, max: IDLE_SECONDS });
    } else {
      throw new Error(USAGE);
    }
  }
  return options;
}

/**
 * A port the preview may ask for: one any program may take, and not the sign-in's. 0 is any
 * free port, which the tests use.
 * @param {string | undefined} text
 */
function readPort(text) {
  const port = readNumber(text, { min: 0, max: 65535 });
  const isAllowed = port === 0 || (port >= 1024 && port !== CONNECT_PORT);
  if (!isAllowed) {
    throw new Error(USAGE);
  }
  return port;
}

/**
 * @param {string | undefined} text
 * @param {{ min: number, max: number }} range
 */
function readNumber(text, range) {
  const number = Number(text);
  const isInRange =
    text !== undefined && /^\d+$/.test(text) && number >= range.min && number <= range.max;
  if (!isInRange) {
    throw new Error(USAGE);
  }
  return number;
}
