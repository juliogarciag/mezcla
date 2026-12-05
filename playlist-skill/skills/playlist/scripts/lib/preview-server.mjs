import { readFile } from 'node:fs/promises';

import { CLIP_SOURCE, COVER_SOURCE } from './apple-url.mjs';
import { isOwnHost, isSameText, readBody, sendText, startLoopbackServer } from './loopback.mjs';
import { buildPageList, countClips, readPreview } from './preview-list.mjs';

/**
 * The preview page's server: it serves the one page a list is listened to on, takes each new
 * list from `preview.mjs` and pushes it to the page, which redraws in place. It listens on this
 * machine only, holds no key of Apple's and no token, asks Apple nothing, and stops by itself
 * when no list has come for a while.
 *
 * Two kinds of request. What a browser asks for (the page, its style, its script, the stream of
 * lists) is given to anyone on this machine who names the server's own host: it is a list of
 * songs. What changes or stops the server needs the key the starting script made, which only
 * that script and the record hold: the page does not have it, and sends nothing.
 */

const PAGE_DIRECTORY = new URL('../page/', import.meta.url);
// 300 songs, each with three addresses of up to 2,000 characters and its texts.
const BODY_MAX_BYTES = 4 * 1024 * 1024;
const KEY_HEADER = 'x-mezcla-preview-key';
// Only the page's own files run or style it, covers and clips come from Apple's hosts for them,
// and the one thing the page connects to is the stream of lists on its own origin.
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  `img-src ${COVER_SOURCE}`,
  `media-src ${CLIP_SOURCE}`,
  "style-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
// No cache keeps a page of an older skill, no other site frames or reads it, and a click on a
// song's link tells Apple nothing about where it came from.
const PAGE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
};

const PAGE_FILES = new Map([
  ['GET /', { name: 'preview.html', contentType: 'text/html; charset=utf-8' }],
  ['GET /preview.css', { name: 'preview.css', contentType: 'text/css; charset=utf-8' }],
  ['GET /preview.js', { name: 'preview.js', contentType: 'text/javascript; charset=utf-8' }],
]);
const KEYED_ROUTES = ['GET /state', 'POST /list', 'POST /stop'];

/**
 * @typedef {(callback: () => void, milliseconds: number) => () => void} TimerStarter
 *   Calls back once after a while, unless the function it returns is called first.
 *
 * @typedef {object} PreviewState
 * @property {string | null} name The list's name, null before the first list.
 * @property {number} songCount
 * @property {number} clipCount
 * @property {number} pageCount How many pages are open on the server and get each list.
 *
 * @typedef {object} PreviewServer
 * @property {number} port
 * @property {string} url The address of the page.
 * @property {Promise<void>} stopped Settles once the server has stopped, whatever stopped it.
 * @property {() => Promise<void>} stop
 */

/**
 * @param {object} options
 * @param {string} options.key What a request that changes or stops the server has to carry.
 * @param {number} options.port 0 takes any free port.
 * @param {number} options.idleMilliseconds How long after the last list the server stops.
 * @param {TimerStarter} [options.startTimer] Time, for a test to hold.
 * @returns {Promise<PreviewServer>} Throws a PortTakenError when the port is somebody's.
 */
export async function startPreviewServer(options) {
  const startTimer = options.startTimer ?? startRealTimer;
  const files = await readPageFiles();
  /** @type {import('./preview-list.mjs').Preview | null} */
  let preview = null;
  /** @type {Set<import('node:http').ServerResponse>} */
  const pages = new Set();
  let origin = '';
  let isStopped = false;
  /** @type {() => void} */
  let finishStopping = () => {};
  /** @type {Promise<void>} */
  const stopped = new Promise((resolve) => {
    finishStopping = resolve;
  });

  /** @returns {PreviewState} */
  function getState() {
    return {
      name: preview === null ? null : preview.name,
      songCount: preview === null ? 0 : preview.songs.length,
      clipCount: preview === null ? 0 : countClips(preview),
      pageCount: pages.size,
    };
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function answerRequest(request, response) {
    // A page of another site, or a name that only resolves to this machine, is not this server's.
    const isForThisServer = isOwnHost(request, origin);
    if (!isForThisServer) {
      sendText(response, 403, 'Forbidden');
      return;
    }
    const route = `${request.method} ${request.url}`;
    const file = files.get(route);
    if (file !== undefined) {
      sendFile(response, file);
      return;
    }
    if (route === 'GET /events') {
      openStream(request, response);
      return;
    }
    if (!KEYED_ROUTES.includes(route)) {
      sendText(response, 404, 'Not found');
      return;
    }
    // A browser names the page a request comes from, and no page has the key: only a script does.
    const isFromScript = request.headers.origin === undefined;
    const isAllowed = isFromScript && isSameText(request.headers[KEY_HEADER], options.key);
    if (!isAllowed) {
      request.resume();
      sendText(response, 403, 'Forbidden');
      return;
    }
    if (route === 'GET /state') {
      sendJson(response, 200, getState());
      return;
    }
    if (route === 'POST /stop') {
      // Once the answer has left: stopping ends every connection, this one included.
      response.on('finish', () => {
        stop().catch(() => {});
      });
      sendJson(response, 200, getState());
      return;
    }
    await takeList(request, response);
  }

  /**
   * A page's stream: the list as it is now, then every list that comes.
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  function openStream(request, response) {
    response.writeHead(200, {
      ...PAGE_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
    });
    // A first line at once, so the page knows it is connected before any list.
    response.write(': mezcla preview\n\n');
    if (preview !== null) {
      response.write(buildListEvent(preview));
    }
    pages.add(response);
    request.on('close', () => pages.delete(response));
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function takeList(request, response) {
    const body = await readBody(request, BODY_MAX_BYTES);
    if (body === null) {
      sendText(response, 413, 'The list is too large.');
      return;
    }
    let list;
    try {
      // Checked again here: what a socket hands over is not known to be what preview.mjs read.
      list = readPreview(body);
    } catch (error) {
      sendText(response, 400, error instanceof Error ? error.message : 'Not a list.');
      return;
    }
    preview = list;
    const event = buildListEvent(list);
    for (const page of pages) {
      page.write(event);
    }
    resetIdleTimer();
    sendJson(response, 200, getState());
  }

  async function stop() {
    if (isStopped) {
      return;
    }
    isStopped = true;
    stopIdleTimer();
    for (const page of pages) {
      page.end();
    }
    await server.stop();
    finishStopping();
  }

  let stopIdleTimer = () => {};
  function resetIdleTimer() {
    stopIdleTimer();
    stopIdleTimer = startTimer(() => {
      stop().catch(() => {});
    }, options.idleMilliseconds);
  }

  const server = await startLoopbackServer(options.port, answerRequest);
  origin = server.origin;
  resetIdleTimer();

  return { port: server.port, url: `${origin}/`, stopped, stop };
}

/**
 * Asks a preview server on this machine something, with the key. Null when nothing answers
 * there, or when what answers is not that server or does not take the key.
 * @param {object} request
 * @param {number} request.port
 * @param {string} request.key
 * @param {'GET /state' | 'POST /list' | 'POST /stop'} request.route
 * @param {string} [request.body]
 * @param {number} request.timeoutMilliseconds
 * @returns {Promise<{ state: PreviewState } | { problem: string } | null>}
 *   `problem` is what the server says is wrong with a list it was sent.
 */
export async function requestPreviewServer(request) {
  const [method, path] = request.route.split(' ');
  let response;
  let text;
  try {
    response = await fetch(`http://localhost:${request.port}${path}`, {
      method,
      headers: { [KEY_HEADER]: request.key, 'Content-Type': 'application/json' },
      body: request.body,
      redirect: 'error',
      signal: AbortSignal.timeout(request.timeoutMilliseconds),
    });
    text = await response.text();
  } catch {
    return null;
  }
  const isRefusedList = request.route === 'POST /list' && response.status === 400;
  if (isRefusedList) {
    return { problem: text.slice(0, 500) };
  }
  if (response.status !== 200) {
    return null;
  }
  const state = readState(text);
  return state === null ? null : { state };
}

/**
 * @param {string} text
 * @returns {PreviewState | null}
 */
function readState(text) {
  let state;
  try {
    state = JSON.parse(text);
  } catch {
    return null;
  }
  const isObject = typeof state === 'object' && state !== null;
  const hasName = isObject && (state.name === null || typeof state.name === 'string');
  const isState =
    hasName &&
    Number.isInteger(state.songCount) &&
    Number.isInteger(state.clipCount) &&
    Number.isInteger(state.pageCount);
  if (!isState) {
    return null;
  }
  return {
    name: state.name,
    songCount: state.songCount,
    clipCount: state.clipCount,
    pageCount: state.pageCount,
  };
}

/** @typedef {{ contentType: string, body: string }} PageFile */

/** @returns {Promise<Map<string, PageFile>>} */
async function readPageFiles() {
  /** @type {Map<string, PageFile>} */
  const files = new Map();
  for (const [route, file] of PAGE_FILES) {
    files.set(route, {
      contentType: file.contentType,
      body: await readFile(new URL(file.name, PAGE_DIRECTORY), 'utf8'),
    });
  }
  return files;
}

/**
 * One list as the stream carries it: a line of JSON, which has no line break in it.
 * @param {import('./preview-list.mjs').Preview} preview
 */
function buildListEvent(preview) {
  return `event: list\ndata: ${JSON.stringify(buildPageList(preview))}\n\n`;
}

/** @type {TimerStarter} */
function startRealTimer(callback, milliseconds) {
  const timer = setTimeout(callback, milliseconds);
  return () => clearTimeout(timer);
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {PageFile} file
 */
function sendFile(response, file) {
  response.writeHead(200, { ...PAGE_HEADERS, 'Content-Type': file.contentType });
  response.end(file.body);
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
}
