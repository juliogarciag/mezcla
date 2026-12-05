import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { PortTakenError } from './loopback.mjs';
import { countClips } from './preview-list.mjs';
import { makePreviewKey, readPreviewRecord, writePreviewRecord } from './preview-record.mjs';
import { requestPreviewServer, startPreviewServer } from './preview-server.mjs';

/**
 * How `preview.mjs` and the preview server find each other. The server is a process of its own
 * that outlives the command that started it; where it listens and the key it asks for are in a
 * record only the user can read. Each case has one answer:
 *
 * - No record, or one whose server does not answer or does not take its key: a server is started.
 * - A server that runs and takes the record's key: it is sent the list, and none is started.
 * - Two starts at once: the port is the lock. The one that finds it taken waits for the other's
 *   record, sees that its server answers, and steps aside.
 * - A port taken by something else: the next one, ten in all, then a failure in words.
 */

/** The first port a preview server asks for, one above the sign-in's. */
export const PREVIEW_PORT = 8792;
/** How long after the last list a server stops by itself. */
export const IDLE_SECONDS = 30 * 60;
const PORT_COUNT = 10;
const REQUEST_TIMEOUT_MILLISECONDS = 5000;
const START_TIMEOUT_MILLISECONDS = 15_000;
const OPEN_TIMEOUT_MILLISECONDS = 15_000;
// A start that found its port taken gives the other start this long to write its record.
const RECORD_TRY_COUNT = 10;
const RECORD_WAIT_MILLISECONDS = 100;
// A page left open retries every two seconds: a new server on the old port gives it this long
// to come back before a second tab is opened.
const PAGE_TRY_COUNT = 8;
const PAGE_WAIT_MILLISECONDS = 500;
const SERVER_SCRIPT_PATH = fileURLToPath(new URL('../preview-server.mjs', import.meta.url));

/**
 * @typedef {import('./preview-record.mjs').PreviewRecord} PreviewRecord
 * @typedef {(milliseconds: number) => Promise<void>} Waiter
 *
 * @typedef {object} ServerStart What a server process is started with.
 * @property {string} key
 * @property {number} port The first port to ask for; 0 takes any free one.
 * @property {number} idleSeconds
 *
 * @typedef {object} ServerReady What a server process says once, when it is ready or steps aside.
 * @property {number} port
 * @property {boolean} isRunning Whether a server was already running there, so none was started.
 *
 * @typedef {(start: ServerStart) => Promise<ServerReady>} ServerProcessStarter
 *
 * @typedef {object} PreviewReport What `preview.mjs` prints after a list was sent.
 * @property {string} pageUrl
 * @property {number} songCount
 * @property {number} clipCount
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
    openPageCount = await waitForPage(record, options.wait);
  }
  const pageUrl = `http://localhost:${record.port}/`;
  const shouldOpen = options.shouldOpen && openPageCount === 0;
  const isOpened = shouldOpen && (await options.openPage(pageUrl));
  return {
    pageUrl,
    songCount: preview.songs.length,
    clipCount: countClips(preview),
    isStarted,
    openPageCount,
    isOpened,
  };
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
 * @returns {Promise<ServerReady & { server: import('./preview-server.mjs').PreviewServer | null }>}
 */
export async function runPreviewServer(options) {
  const start = options.start;
  const ports =
    start.port === 0 ? [0] : Array.from({ length: PORT_COUNT }, (_, index) => start.port + index);
  for (const port of ports) {
    const server = await findFreeServer(port, options);
    if (server !== null) {
      try {
        await writePreviewRecord(options.recordDirectory, { port: server.port, key: start.key });
      } catch (error) {
        await server.stop();
        throw error;
      }
      return { port: server.port, isRunning: false, server };
    }
    const isRunning = await isRecordedServerRunning(port, options);
    if (isRunning) {
      return { port, isRunning: true, server: null };
    }
  }
  throw new Error(
    `Ports ${start.port} to ${start.port + PORT_COUNT - 1} are taken on this machine by something else: the preview page has nowhere to be served from. Pass --port <n> for another.`,
  );
}

/**
 * Starts the server as a process of its own, which goes on after this one ends, and gives what
 * it says once it is ready. The key goes to it on its standard input: not on a command line,
 * which other users of the machine can list.
 * @type {ServerProcessStarter}
 */
export function startServerProcess(start) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_SCRIPT_PATH], {
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let output = '';
    /** @param {() => void} settle */
    const finishStart = (settle) => {
      clearTimeout(timeout);
      child.stdout.destroy();
      child.unref();
      settle();
    };
    const timeout = setTimeout(() => {
      child.kill();
      finishStart(() => reject(new Error('The preview server took too long to start.')));
    }, START_TIMEOUT_MILLISECONDS);
    child.on('error', () => {
      finishStart(() => reject(new Error('The preview server could not be started.')));
    });
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
    });
    // The process writes one line and closes its end only by ending: a server that is ready
    // keeps running, so its line is read as soon as it is whole.
    child.stdout.on('data', () => {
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
 * @param {PreviewRecord} record
 * @param {string} body
 */
function sendList(record, body) {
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
  if (!ready.isRunning) {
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
async function waitForPage(record, wait) {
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
 */
async function findFreeServer(port, options) {
  try {
    return await startPreviewServer({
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
async function isRecordedServerRunning(port, options) {
  for (let turn = 0; turn < RECORD_TRY_COUNT; turn += 1) {
    const record = await readPreviewRecord(options.recordDirectory);
    const isRecorded = record !== null && record.port === port;
    if (isRecorded) {
      const answer = await requestPreviewServer({
        port,
        key: record.key,
        route: 'GET /state',
        timeoutMilliseconds: REQUEST_TIMEOUT_MILLISECONDS,
      });
      return answer !== null;
    }
    await options.wait(RECORD_WAIT_MILLISECONDS);
  }
  return false;
}

/**
 * @param {string} output What the server process wrote: one line of JSON, or nothing.
 * @param {{ resolve: (ready: ServerReady) => void, reject: (error: Error) => void }} promise
 */
function finishServerStart(output, promise) {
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
    typeof ready.isRunning === 'boolean';
  if (isReady) {
    promise.resolve({ port: ready.port, isRunning: ready.isRunning });
    return;
  }
  const hasProblem = typeof ready?.problem === 'string';
  promise.reject(
    new Error(hasProblem ? ready.problem : 'The preview server stopped before it was ready.'),
  );
}
