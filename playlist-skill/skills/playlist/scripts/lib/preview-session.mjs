import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { CONNECT_PORT } from './connect-server.mjs';
import { PortTakenError } from './loopback.mjs';
import { makePreviewKey, readPreviewRecord, writePreviewRecord } from './preview-record.mjs';
import { requestCurrentList, requestPreviewServer, startPreviewServer } from './preview-server.mjs';

/**
 * How `preview.mjs` and the preview server find each other. The server is a process of its own
 * that outlives the command that started it; where it listens and the key a request to it has
 * to prove are in a record only the user can read. Each case has one answer:
 *
 * - No record, or one whose server does not answer or does not prove its key: a server is
 *   started.
 * - A server that runs and proves the record's key: it is sent the list, and none is started.
 *   The list goes to nothing that has not proven the key first.
 * - Two starts at once: the port is the lock. The one that finds it taken waits for the other's
 *   record, sees that its server proves the record's key, and steps aside.
 * - A port taken by something else: the next one, ten in all, then a failure in words. The
 *   sign-in's own port is never one of them.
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
// A start that found its port taken gives the other start this long to write its record.
const RECORD_TRY_COUNT = 10;
const RECORD_WAIT_MILLISECONDS = 100;
// Short: the one port the record names is asked ten times within the time a start is given.
const RECORD_REQUEST_TIMEOUT_MILLISECONDS = 500;
// A page left open retries every two seconds: a new server on the old port gives it this long
// to come back before a second tab is opened.
const PAGE_TRY_COUNT = 8;
const PAGE_WAIT_MILLISECONDS = 500;
const SERVER_SCRIPT_PATH = fileURLToPath(new URL('../preview-server.mjs', import.meta.url));

/**
 * @typedef {import('./preview-record.mjs').PreviewRecord} PreviewRecord
 * @typedef {import('./preview-list.mjs').CurrentList} CurrentList
 * @typedef {(milliseconds: number) => Promise<void>} Waiter
 *
 * @typedef {object} ServerStart What a server process is started with.
 * @property {string} key
 * @property {number} port The first port to ask for; 0 takes any free one.
 * @property {number} idleSeconds
 *
 * @typedef {object} ServerReady What a server process says once, when it is ready or steps aside.
 * @property {number} port
 * @property {boolean} isAlreadyRunning Whether a server already ran there, so none was started.
 *
 * @typedef {(start: ServerStart) => Promise<ServerReady>} ServerProcessStarter
 *
 * @typedef {object} PreviewReport What `preview.mjs` prints after a list was sent.
 * @property {string} pageUrl
 * @property {number} songCount
 * @property {number} clipCount
 * @property {number} mentionCount
 * @property {number} revision What a later list names to say it was made from this one.
 * @property {boolean} isStarted Whether this run had to start the server.
 * @property {number} openPageCount How many pages were open and got the list.
 * @property {boolean} isOpened Whether this run opened the page in a browser.
 */

/**
 * Sends a list to the preview server, starting it when none runs, and opens the page when no
 * page is open on it.
 * @param {import('./preview-list.mjs').Preview} preview
 * @param {object} options
 * @param {string} options.recordDirectory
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
  const previousRecord = await readPreviewRecord(options.recordDirectory);
  let record = previousRecord;
  let answer = record === null ? null : await sendList(record, body);
  let isStarted = false;
  if (answer === null) {
    const started = await startServer(options);
    record = started.record;
    isStarted = started.isStarted;
    answer = await sendList(record, body);
  }
  const isAnswered = record !== null && answer !== null;
  if (!isAnswered) {
    throw new Error('The preview server was started and did not take the list. Run this again.');
  }
  if ('problem' in answer) {
    throw new Error(answer.problem);
  }
  let openPageCount = answer.state.pageCount;
  // A page left open by a server that stopped finds a new one on the same port by itself.
  const canPageReturn = isStarted && openPageCount === 0 && previousRecord?.port === record.port;
  if (canPageReturn) {
    openPageCount = await countReturnedPages(record, options.wait);
  }
  const pageUrl = `http://localhost:${record.port}/`;
  const shouldOpen = options.shouldOpen && openPageCount === 0;
  const isOpened = shouldOpen && (await options.openPage(pageUrl));
  return {
    pageUrl,
    // As the server counts them: it is what the page shows.
    songCount: answer.state.songCount,
    clipCount: answer.state.clipCount,
    mentionCount: answer.state.mentionCount,
    revision: answer.state.revision,
    isStarted,
    openPageCount,
    isOpened,
  };
}

/**
 * The list as the page shows it, with the swaps made there, or that no server runs: its list
 * and its swaps went with it. Starts nothing.
 * @param {string} recordDirectory
 * @returns {Promise<{ isRunning: false } | ({ isRunning: true } & CurrentList)>}
 */
export async function readCurrentPreview(recordDirectory) {
  const record = await readPreviewRecord(recordDirectory);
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
 * Stops the preview server, when one runs. The page stays as it is and keeps playing.
 * @param {string} recordDirectory
 * @returns {Promise<{ isStopped: boolean }>}
 */
export async function stopPreview(recordDirectory) {
  const record = await readPreviewRecord(recordDirectory);
  if (record === null) {
    return { isStopped: false };
  }
  const answer = await requestPreviewServer({
    port: record.port,
    key: record.key,
    route: 'POST /stop',
    timeoutMilliseconds: REQUEST_TIMEOUT_MILLISECONDS,
  });
  return { isStopped: answer !== null };
}

/**
 * What a server process does: listens on the first port that is free, records where, and gives
 * the server back; or steps aside, when the port is taken by a server the record vouches for.
 * @param {object} options
 * @param {ServerStart} options.start
 * @param {string} options.recordDirectory
 * @param {Waiter} options.wait
 * @param {import('./preview-server.mjs').TimerStarter} [options.startTimer]
 * @param {typeof startPreviewServer} [options.startServer] A test's, in place of a real one.
 * @returns {Promise<ServerReady & { server: import('./preview-server.mjs').PreviewServer | null }>}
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
        await writePreviewRecord(options.recordDirectory, { port: server.port, key: start.key });
      } catch (error) {
        await server.stop();
        throw error;
      }
      return { port: server.port, isAlreadyRunning: false, server };
    }
    const isAlreadyRunning = port !== 0 && (await isRecordedServerOnPort(port, options));
    if (isAlreadyRunning) {
      return { port, isAlreadyRunning: true, server: null };
    }
  }
  if (start.port === 0) {
    throw new Error('No free port was found on this machine for the preview page. Run this again.');
  }
  throw new Error(
    `Ports ${start.port} to ${lastPort} are taken on this machine by something else: the preview page has nowhere to be served from. Pass --port <n> for another.`,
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
 * Starts a server and gives its record: this run's own, or the one of the start that got there
 * first, which is then not this run's to call started.
 * @param {object} options
 * @param {string} options.recordDirectory
 * @param {number} options.port
 * @param {number} options.idleSeconds
 * @param {ServerProcessStarter} options.startServerProcess
 * @returns {Promise<{ record: PreviewRecord, isStarted: boolean }>}
 */
async function startServer(options) {
  const key = makePreviewKey();
  const ready = await options.startServerProcess({
    key,
    port: options.port,
    idleSeconds: options.idleSeconds,
  });
  if (!ready.isAlreadyRunning) {
    return { record: { port: ready.port, key }, isStarted: true };
  }
  const record = await readPreviewRecord(options.recordDirectory);
  const isRecorded = record !== null && record.port === ready.port;
  if (!isRecorded) {
    throw new Error('Another preview server was starting and cannot be found. Run this again.');
  }
  return { record, isStarted: false };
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
 * Whether what has a port is a preview server the record vouches for: the record names that
 * port, and what listens there takes the record's key. Another start that just took the port
 * may not have written its record yet, so this asks a few times.
 * @param {number} port
 * @param {{ recordDirectory: string, wait: Waiter }} options
 */
async function isRecordedServerOnPort(port, options) {
  for (let turn = 0; turn < RECORD_TRY_COUNT; turn += 1) {
    const record = await readPreviewRecord(options.recordDirectory);
    const isRecorded = record !== null && record.port === port;
    // A record of that port whose key is not proven may be an older server's, about to be
    // written over by the start that holds the port now: it is asked again.
    const isProven =
      isRecorded &&
      (await requestPreviewServer({
        port,
        key: record.key,
        route: 'GET /state',
        timeoutMilliseconds: RECORD_REQUEST_TIMEOUT_MILLISECONDS,
      })) !== null;
    if (isProven) {
      return true;
    }
    await options.wait(RECORD_WAIT_MILLISECONDS);
  }
  return false;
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
    Number.isInteger(ready.port) &&
    typeof ready.isAlreadyRunning === 'boolean';
  if (isReady) {
    outcome.resolve({ port: ready.port, isAlreadyRunning: ready.isAlreadyRunning });
    return;
  }
  const hasProblem = typeof ready?.problem === 'string';
  outcome.reject(
    new Error(hasProblem ? ready.problem : 'The preview server stopped before it was ready.'),
  );
}
