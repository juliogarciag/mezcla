import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { CONNECT_PORT } from './connect-server.mjs';
import { PortTakenError } from './loopback.mjs';
import {
  findPageRecord,
  isPreviewPort,
  buildPageName,
  makePreviewKey,
  makeServerId,
  readPreviewRecord,
  writePreviewRecord,
} from './preview-record.mjs';
import { requestCurrentList, requestPreviewServer, startPreviewServer } from './preview-server.mjs';

/**
 * How `preview.mjs` and a preview server find each other. Each playlist has a server of its own:
 * a process that outlives the command that started it, on a port of its own, with a key of its
 * own that a request has to prove. Where it listens, the key and its id are in a record only the
 * user can read, one a port. Each case has one answer:
 *
 * - A list sent with no page named: a server is started for it on the first port that is free,
 *   whatever other servers run. It never goes to a server that was already there.
 * - A list, a reading or a stop that names a page (`<port>-<id>`, as the first send printed it):
 *   it goes to the server the record of that port vouches for, when the record has that id and
 *   the server proves the record's key. Nothing that has not proven the key is sent a list.
 * - A page whose server is gone, or whose port another server has since taken: nothing is sent
 *   and nothing started. The list and its swaps went with the server, and the script says so.
 * - Two starts at once: the port is the lock, and the one that finds it taken takes the next.
 * - A port taken by anything, another preview server included: the next one, ten in all, then a
 *   failure in words. The sign-in's own port is never one of them.
 */

/** The first port a preview server asks for, one above the sign-in's. */
export const PREVIEW_PORT = 8792;
/** How long after the last list or swap a server stops by itself. */
export const IDLE_SECONDS = 30 * 60;
const PORT_COUNT = 10;
const PORT_MAX = 65535;
// With any free port asked for, the second loopback address may have the one the first got.
const ANY_PORT_TRY_COUNT = 3;
const REQUEST_TIMEOUT_MILLISECONDS = 5000;
const START_TIMEOUT_MILLISECONDS = 30_000;
const OPEN_TIMEOUT_MILLISECONDS = 15_000;
// A page left open retries every two seconds: a new server on the old port gives it this long
// to come back before a second tab is opened.
const PAGE_TRY_COUNT = 8;
const PAGE_WAIT_MILLISECONDS = 500;
const SERVER_SCRIPT_PATH = fileURLToPath(new URL('../preview-server.mjs', import.meta.url));

/**
 * @typedef {import('./preview-record.mjs').PreviewRecord} PreviewRecord
 * @typedef {import('./preview-record.mjs').PreviewPage} PreviewPage
 * @typedef {import('./preview-list.mjs').CurrentList} CurrentList
 * @typedef {(milliseconds: number) => Promise<void>} Waiter
 *
 * @typedef {object} ServerStart What a server process is started with.
 * @property {string} key
 * @property {string} id
 * @property {number} port The first port to ask for; 0 takes any free one.
 * @property {number} idleSeconds
 *
 * @typedef {object} ServerReady What a server process says once, when it is ready.
 * @property {number} port
 * @property {boolean} hasEarlierRecord Whether a server that is gone was on record for that
 *   port: a page of its may still be open there.
 *
 * @typedef {(start: ServerStart) => Promise<ServerReady>} ServerProcessStarter
 *
 * @typedef {object} PreviewReport What `preview.mjs` prints after a list was sent.
 * @property {string} pageUrl
 * @property {string} page What the session names this list's server by from now on.
 * @property {number} songCount
 * @property {number} clipCount
 * @property {number} mentionCount
 * @property {number} revision What a later list names to say it was made from this one.
 * @property {boolean} isStarted Whether this run started the server: it named no page.
 * @property {number} openPageCount How many pages were open and got the list.
 * @property {boolean} isOpened Whether this run opened the page in a browser.
 */

/**
 * Shows a list: on a server started for it when no page is named, or on the server of the page
 * that is. Opens the page when no page is open on that server.
 * @param {import('./preview-list.mjs').Preview} preview
 * @param {object} options
 * @param {string} options.recordDirectory
 * @param {PreviewPage | null} options.page The session's own server, or null for a new one.
 * @param {number} options.port The first port a new server asks for.
 * @param {number} options.idleSeconds
 * @param {boolean} options.shouldOpen
 * @param {ServerProcessStarter} options.startServerProcess
 * @param {(pageUrl: string) => Promise<boolean>} options.openPage
 * @param {Waiter} options.wait
 * @returns {Promise<PreviewReport>}
 */
export async function showPreview(preview, options) {
  const body = JSON.stringify(preview);
  const page = options.page;
  if (page !== null) {
    const record = await findPageRecord(options.recordDirectory, page);
    const answer = record === null ? null : await sendList(record, body);
    const isAnswered = record !== null && answer !== null;
    if (!isAnswered) {
      throw new Error(buildGonePageProblem(page));
    }
    return finishShowing({ record, answer, hasEarlierRecord: false, isStarted: false }, options);
  }
  const started = await startServer(options);
  try {
    const answer = await sendList(started.record, body);
    if (answer === null) {
      throw new Error('The preview server was started and did not take the list. Run this again.');
    }
    return await finishShowing({ ...started, answer, isStarted: true }, options);
  } catch (error) {
    // A server started for a list it did not take is nobody's: it is not left to hold a port.
    await requestStop(started.record);
    throw error;
  }
}

/**
 * The list as a page shows it, with the swaps made there, or that its server is gone: its list
 * and its swaps went with it. Starts nothing, and asks no server but that page's.
 * @param {string} recordDirectory
 * @param {PreviewPage} page
 * @returns {Promise<{ isRunning: false } | ({ isRunning: true } & CurrentList)>}
 */
export async function readCurrentPreview(recordDirectory, page) {
  const record = await findPageRecord(recordDirectory, page);
  if (record === null) {
    return { isRunning: false };
  }
  const list = await requestCurrentList({
    port: record.port,
    key: record.key,
    timeoutMilliseconds: REQUEST_TIMEOUT_MILLISECONDS,
  });
  if (list === null) {
    return { isRunning: false };
  }
  return { isRunning: true, ...list };
}

/**
 * Stops a page's server, when it runs, and no other. The page stays as it is and keeps playing.
 * @param {string} recordDirectory
 * @param {PreviewPage} page
 * @returns {Promise<{ isStopped: boolean }>}
 */
export async function stopPreview(recordDirectory, page) {
  const record = await findPageRecord(recordDirectory, page);
  if (record === null) {
    return { isStopped: false };
  }
  return { isStopped: await requestStop(record) };
}

/**
 * What a server process does: listens on the first port that is free, records where, and gives
 * the server back. A port that is taken is passed over, whoever has it: another playlist's
 * server is as much somebody else's as any other program.
 * @param {object} options
 * @param {ServerStart} options.start
 * @param {string} options.recordDirectory
 * @param {import('./preview-server.mjs').TimerStarter} [options.startTimer]
 * @param {typeof startPreviewServer} [options.startServer] A test's, in place of a real one.
 * @returns {Promise<ServerReady & { server: import('./preview-server.mjs').PreviewServer }>}
 */
export async function runPreviewServer(options) {
  const start = options.start;
  const lastPort = Math.min(start.port + PORT_COUNT - 1, PORT_MAX);
  const ports =
    start.port === 0
      ? Array.from({ length: ANY_PORT_TRY_COUNT }, () => 0)
      : Array.from({ length: lastPort - start.port + 1 }, (_, index) => start.port + index).filter(
          (port) => port !== CONNECT_PORT,
        );
  for (const port of ports) {
    const server = await startServerOnPort(port, options);
    if (server !== null) {
      try {
        // The record of a server that had this port before, and is gone: the port is free.
        const earlierRecord = await readPreviewRecord(options.recordDirectory, server.port);
        const record = { port: server.port, key: start.key, id: start.id };
        await writePreviewRecord(options.recordDirectory, record);
        return { port: server.port, hasEarlierRecord: earlierRecord !== null, server };
      } catch (error) {
        await server.stop();
        throw error;
      }
    }
  }
  if (start.port === 0) {
    throw new Error('No free port was found on this machine for the preview page. Run this again.');
  }
  throw new Error(
    `Ports ${start.port} to ${lastPort} are all taken on this machine, by preview pages of other playlists or by something else: this one has nowhere to be served from. A preview page's server stops by itself 30 minutes after its last list or swap, and preview.mjs --stop --page <page> stops the one of a playlist that is done with. Pass --port 0 for any free port.`,
  );
}

/**
 * Starts the server as a process of its own, which goes on after this one ends, and gives what
 * it says once it is ready. The key goes to it on its standard input: not on a command line or
 * in its environment, which other users of the machine can list.
 * @param {ServerStart} start
 * @param {object} [options] What a test puts in place of the real script, process and clock.
 * @param {string} [options.scriptPath]
 * @param {typeof spawn} [options.spawnProcess]
 * @param {import('./preview-server.mjs').TimerStarter} [options.startTimer]
 * @returns {Promise<ServerReady>}
 */
export function startServerProcess(start, options = {}) {
  const spawnProcess = options.spawnProcess ?? spawn;
  const startTimer = options.startTimer ?? startRealTimer;
  return new Promise((resolve, reject) => {
    const child = spawnProcess(process.execPath, [options.scriptPath ?? SERVER_SCRIPT_PATH], {
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let output = '';
    let isFinished = false;
    /** @param {() => void} settle */
    const finishStart = (settle) => {
      if (isFinished) {
        return;
      }
      isFinished = true;
      stopTimeout();
      child.stdout.destroy();
      child.unref();
      settle();
    };
    const stopTimeout = startTimer(() => {
      child.kill();
      finishStart(() => reject(new Error('The preview server took too long to start.')));
    }, START_TIMEOUT_MILLISECONDS);
    child.on('error', () => {
      finishStart(() => reject(new Error('The preview server could not be started.')));
    });
    // A server that is ready keeps running and never closes its end: its one line is read as
    // soon as it is whole. A process that ends without one has closed it.
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
      if (output.includes('\n')) {
        finishStart(() => finishServerStart(output, { resolve, reject }));
      }
    });
    child.stdout.on('end', () => {
      finishStart(() => finishServerStart(output, { resolve, reject }));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(start));
  });
}

/** @type {import('./preview-server.mjs').TimerStarter} */
function startRealTimer(callback, milliseconds) {
  const timer = setTimeout(callback, milliseconds);
  return () => clearTimeout(timer);
}

/**
 * Opens the page in a browser and says whether that worked. The address is handed over as one
 * argument, with no shell, and an opener that does not come back is given up on.
 * @param {string} pageUrl
 * @param {object} options
 * @param {string} options.platform
 * @param {'safari' | 'default'} options.browser Safari is a Mac's; elsewhere it is the default.
 * @param {typeof import('node:child_process').execFile} options.runFile
 * @returns {Promise<boolean>}
 */
export function openPreviewPage(pageUrl, options) {
  return new Promise((finishOpening) => {
    const [command, ...args] = buildOpenCommand(pageUrl, options);
    options.runFile(command ?? '', args, { timeout: OPEN_TIMEOUT_MILLISECONDS }, (error) =>
      finishOpening(error === null),
    );
  });
}

/**
 * @param {string} pageUrl
 * @param {{ platform: string, browser: 'safari' | 'default' }} options
 */
function buildOpenCommand(pageUrl, options) {
  // A Mac's own opener by its full path; elsewhere whichever the PATH has.
  if (options.platform !== 'darwin') {
    return ['xdg-open', pageUrl];
  }
  return options.browser === 'safari'
    ? ['/usr/bin/open', '-a', 'Safari', pageUrl]
    : ['/usr/bin/open', pageUrl];
}

/**
 * Sends the list to the server on record, once it has proven the record's key: what else may
 * listen on that port is asked for a state it cannot give, and gets no list.
 * @param {PreviewRecord} record
 * @param {string} body
 */
async function sendList(record, body) {
  const state = await requestPreviewServer({
    port: record.port,
    key: record.key,
    route: 'GET /state',
    timeoutMilliseconds: REQUEST_TIMEOUT_MILLISECONDS,
  });
  if (state === null) {
    return null;
  }
  return requestPreviewServer({
    port: record.port,
    key: record.key,
    route: 'POST /list',
    body,
    timeoutMilliseconds: REQUEST_TIMEOUT_MILLISECONDS,
  });
}

/**
 * Starts a server for one list and gives its record, with a key and an id of its own.
 * @param {object} options
 * @param {number} options.port
 * @param {number} options.idleSeconds
 * @param {ServerProcessStarter} options.startServerProcess
 * @returns {Promise<{ record: PreviewRecord, hasEarlierRecord: boolean }>}
 */
async function startServer(options) {
  const key = makePreviewKey();
  const id = makeServerId();
  const ready = await options.startServerProcess({
    key,
    id,
    port: options.port,
    idleSeconds: options.idleSeconds,
  });
  return { record: { port: ready.port, key, id }, hasEarlierRecord: ready.hasEarlierRecord };
}

/**
 * What is printed of a list a server took, once the page was opened when it had to be.
 * @param {object} shown
 * @param {PreviewRecord} shown.record
 * @param {NonNullable<Awaited<ReturnType<typeof requestPreviewServer>>>} shown.answer
 * @param {boolean} shown.hasEarlierRecord
 * @param {boolean} shown.isStarted
 * @param {object} options
 * @param {boolean} options.shouldOpen
 * @param {(pageUrl: string) => Promise<boolean>} options.openPage
 * @param {Waiter} options.wait
 * @returns {Promise<PreviewReport>}
 */
async function finishShowing(shown, options) {
  const answer = shown.answer;
  if ('problem' in answer) {
    throw new Error(answer.problem);
  }
  const record = shown.record;
  let openPageCount = answer.state.pageCount;
  // A page left open by a server that stopped finds a new one on the same port by itself.
  const canPageReturn = shown.isStarted && openPageCount === 0 && shown.hasEarlierRecord;
  if (canPageReturn) {
    openPageCount = await countReturnedPages(record, options.wait);
  }
  const pageUrl = `http://localhost:${record.port}/`;
  const shouldOpen = options.shouldOpen && openPageCount === 0;
  const isOpened = shouldOpen && (await options.openPage(pageUrl));
  return {
    pageUrl,
    page: buildPageName(record),
    // As the server counts them: it is what the page shows.
    songCount: answer.state.songCount,
    clipCount: answer.state.clipCount,
    mentionCount: answer.state.mentionCount,
    revision: answer.state.revision,
    isStarted: shown.isStarted,
    openPageCount,
    isOpened,
  };
}

/**
 * Whether a server took a stop: it proved its record's key in its answer.
 * @param {PreviewRecord} record
 */
async function requestStop(record) {
  const answer = await requestPreviewServer({
    port: record.port,
    key: record.key,
    route: 'POST /stop',
    timeoutMilliseconds: REQUEST_TIMEOUT_MILLISECONDS,
  });
  return answer !== null;
}

/**
 * @param {PreviewPage} page
 */
function buildGonePageProblem(page) {
  return `The preview page ${buildPageName(page)} is no longer served: its server stopped, and the swaps made on the page went with it. Nothing was sent. To show the list again, send it without --page and without a "revision": a new server is started for it.`;
}

/**
 * How many pages are open on a server, asked until one is or the tries are used up.
 * @param {PreviewRecord} record
 * @param {Waiter} wait
 */
async function countReturnedPages(record, wait) {
  for (let turn = 0; turn < PAGE_TRY_COUNT; turn += 1) {
    await wait(PAGE_WAIT_MILLISECONDS);
    const answer = await requestPreviewServer({
      port: record.port,
      key: record.key,
      route: 'GET /state',
      timeoutMilliseconds: REQUEST_TIMEOUT_MILLISECONDS,
    });
    const hasState = answer !== null && 'state' in answer;
    const openPageCount = hasState ? answer.state.pageCount : 0;
    if (openPageCount > 0) {
      return openPageCount;
    }
  }
  return 0;
}

/**
 * A server listening on a port, or null when the port is somebody's.
 * @param {number} port
 * @param {object} options
 * @param {ServerStart} options.start
 * @param {import('./preview-server.mjs').TimerStarter} [options.startTimer]
 * @param {typeof startPreviewServer} [options.startServer]
 */
async function startServerOnPort(port, options) {
  const startServer = options.startServer ?? startPreviewServer;
  try {
    return await startServer({
      key: options.start.key,
      port,
      idleMilliseconds: options.start.idleSeconds * 1000,
      startTimer: options.startTimer,
    });
  } catch (error) {
    if (error instanceof PortTakenError) {
      return null;
    }
    throw error;
  }
}

/**
 * @param {string} output What the server process wrote: one line of JSON, or nothing.
 * @param {{ resolve: (ready: ServerReady) => void, reject: (error: Error) => void }} outcome
 */
function finishServerStart(output, outcome) {
  let ready;
  try {
    ready = JSON.parse(output);
  } catch {
    ready = null;
  }
  const isReady =
    typeof ready === 'object' &&
    ready !== null &&
    isPreviewPort(ready.port) &&
    typeof ready.hasEarlierRecord === 'boolean';
  if (isReady) {
    outcome.resolve({ port: ready.port, hasEarlierRecord: ready.hasEarlierRecord });
    return;
  }
  const hasProblem = typeof ready?.problem === 'string';
  outcome.reject(
    new Error(hasProblem ? ready.problem : 'The preview server stopped before it was ready.'),
  );
}
