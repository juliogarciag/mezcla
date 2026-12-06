#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { getConfigDirectory, readPreviewBrowser } from './lib/config.mjs';
import { readPreview } from './lib/preview-list.mjs';
import { isPreviewPort, openRecordDirectory, readPageName } from './lib/preview-record.mjs';
import { CONNECT_PORT } from './lib/connect-server.mjs';
import {
  IDLE_SECONDS,
  openPreviewPage,
  PREVIEW_PORT,
  readCurrentPreview,
  showPreview,
  startServerProcess,
  stopPreview,
} from './lib/preview-session.mjs';
import { readInput, runScript } from './lib/script.mjs';

/**
 * Shows a matched list on a preview page, one card a song with its clip to play. Each playlist
 * has a page of its own, served by a small server on this machine that this script starts for the
 * first list; the page that is open changes in place with every later one.
 *
 *   echo '{ "name": "...", "songs": [...], "mentions": [...] }' | node preview.mjs [--no-open]
 *   echo '{ ..., "revision": 4 }' | node preview.mjs --page 8792-3fa9c1d2 [--no-open]
 *   node preview.mjs --state --page 8792-3fa9c1d2
 *   node preview.mjs --stop --page 8792-3fa9c1d2
 *
 * Input, on standard input: { "name", "songs" }, each song as search.mjs printed it; "mentions",
 * as many songs the page may swap in, in the same shape; and "revision", the one `--state`
 * printed, when the list was made from what the page showed. Output, as JSON: where the page is,
 * the `page` that names its server, how many songs have a clip, and whether the server was
 * started and the page opened.
 *
 * A list sent with no `--page` is a new playlist: a server is started for it on the first free
 * port from 8792 (`--port <n>` for another first port, 0 for any free one; `--idle-seconds <n>`
 * for a shorter wait than 30 minutes before it stops by itself). `--page <page>` names the server
 * of a list sent before, as that run printed it: the list goes there and nowhere else. `--state`
 * takes no input and prints the list as that page shows it, with the swaps made there; `--stop`
 * stops that page's server. Neither goes without `--page`, so neither reaches another playlist's.
 *
 * Of the config it reads one setting, which browser the page opens in, and neither the key nor
 * the sign-in; it asks Apple nothing and changes nothing in the library.
 */

const USAGE =
  'preview.mjs takes --no-open, --page <page>, --state, --stop, --port <n> and --idle-seconds <n>. A list goes on standard input, with --page <page> when it is for a page a run before printed, and with --port or --idle-seconds only when it starts a new one. --state and --stop each go with --page <page> and nothing else.';
const PAGE_PROBLEM =
  'needs --page <page>, the "page" that the run that first sent this list printed: each playlist has a preview server of its own, and this reaches only the one it names.';
const PAGE_FORMAT_PROBLEM =
  '--page takes the "page" a run of preview.mjs printed, a port and eight characters: 8792-3fa9c1d2.';

runScript(async () => {
  const options = readOptions(process.argv.slice(2));
  const recordDirectory = await openRecordDirectory({
    temporaryDirectory: tmpdir(),
    keptOutDirectories: [getConfigDirectory(), fileURLToPath(new URL('../../..', import.meta.url))],
    userId: process.getuid?.() ?? null,
  });
  if (options.shouldStop) {
    const stop = await stopPreview(recordDirectory, getNamedPage(options));
    console.log(JSON.stringify(stop, null, 2));
    return;
  }
  if (options.shouldReadState) {
    // One line: a long list is read whole, not cut where a screen ends.
    console.log(JSON.stringify(await readCurrentPreview(recordDirectory, getNamedPage(options))));
    return;
  }
  const preview = readPreview(await readInput());
  const browser = await readPreviewBrowser(getConfigDirectory());
  const report = await showPreview(preview, {
    recordDirectory,
    page: options.page,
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
 * @typedef {object} PreviewOptions
 * @property {boolean} shouldOpen
 * @property {boolean} shouldStop
 * @property {boolean} shouldReadState
 * @property {import('./lib/preview-record.mjs').PreviewPage | null} page The server of a list
 *   sent before; null for a list that starts its own. Never null with `shouldStop` or
 *   `shouldReadState`.
 * @property {number} port
 * @property {number} idleSeconds
 *
 * @param {string[]} args
 * @returns {PreviewOptions}
 */
function readOptions(args) {
  /** @type {PreviewOptions} */
  const options = {
    shouldOpen: true,
    shouldStop: false,
    shouldReadState: false,
    page: null,
    port: PREVIEW_PORT,
    idleSeconds: IDLE_SECONDS,
  };
  let hasStartOption = false;
  for (let position = 0; position < args.length; position += 1) {
    const option = args[position];
    if (option === '--no-open') {
      options.shouldOpen = false;
    } else if (option === '--stop') {
      options.shouldStop = true;
    } else if (option === '--state') {
      options.shouldReadState = true;
    } else if (option === '--page') {
      // Once: of two pages named, neither is the one that was meant.
      if (options.page !== null) {
        throw new Error(USAGE);
      }
      position += 1;
      options.page = readPage(args[position]);
    } else if (option === '--port') {
      position += 1;
      options.port = readPort(args[position]);
      hasStartOption = true;
    } else if (option === '--idle-seconds') {
      position += 1;
      // Shorter than the usual wait, never longer: a server is not left running for a day.
      options.idleSeconds = readNumber(args[position], { min: 1, max: IDLE_SECONDS });
      hasStartOption = true;
    } else {
      throw new Error(USAGE);
    }
  }
  const hasPage = options.page !== null;
  const isAction = options.shouldStop || options.shouldReadState;
  // Each of the two takes no list and does one thing, to one server: without the page that
  // names it, it would have to reach another playlist's, so it is refused and reaches none.
  const isActionWithoutPage = isAction && !hasPage;
  if (isActionWithoutPage) {
    throw new Error(`${options.shouldStop ? '--stop' : '--state'} ${PAGE_PROBLEM}`);
  }
  // `--state --page <page>` or `--stop --page <page>`: with anything else it is a mistake.
  const isActionMixed = isAction && args.length !== 3;
  // A port and a wait are a new server's: a page that is named has both already.
  const isPageMixed = hasPage && hasStartOption;
  const isMixed = isActionMixed || isPageMixed;
  if (isMixed) {
    throw new Error(USAGE);
  }
  return options;
}

/**
 * The page a stop or a reading is for. Neither is ever done without one: a run that got here
 * with none fails, and never goes on to send a list or start a server.
 * @param {PreviewOptions} options
 */
function getNamedPage(options) {
  if (options.page === null) {
    throw new Error(USAGE);
  }
  return options.page;
}

/**
 * The server a session names, read from the one argument that names it. It is a port and an id
 * and no path: the record it leads to is found by the number alone.
 * @param {string | undefined} text
 */
function readPage(text) {
  const page = readPageName(text);
  if (page === null) {
    throw new Error(PAGE_FORMAT_PROBLEM);
  }
  return page;
}

/**
 * A port the preview may ask for: one any program may take, and not the sign-in's. 0 is any
 * free port, which the tests use.
 * @param {string | undefined} text
 */
function readPort(text) {
  const port = readNumber(text, { min: 0, max: 65535 });
  const isAllowed = port === 0 || (isPreviewPort(port) && port !== CONNECT_PORT);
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
