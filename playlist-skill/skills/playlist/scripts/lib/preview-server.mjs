import { createHmac, randomBytes } from 'node:crypto';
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
 * lists) is given to whoever on this machine names the server's own host and is not a page of
 * another site: it is a list of songs. What changes or stops the server needs the key the
 * starting script made, which only that script and the record hold: the page does not have it,
 * and sends nothing.
 *
 * The key itself never travels. A request carries a number made for it and a proof worked out
 * from the key, the route and that number; the answer carries a proof worked out from the key,
 * the number and what is answered. So `preview.mjs` knows that what answered is its server, and
 * another program that came to listen on the port learns nothing it can use and is believed in
 * nothing.
 */

const PAGE_DIRECTORY = new URL('../page/', import.meta.url);
// 300 songs, each with three addresses of up to 2,000 characters and its texts.
const BODY_MAX_BYTES = 4 * 1024 * 1024;
const NONCE_HEADER = 'x-mezcla-preview-nonce';
const PROOF_HEADER = 'x-mezcla-preview-proof';
const NONCE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
// More pages than anyone opens. Past it the oldest is let go: nothing can hold them all.
const PAGE_LIMIT = 16;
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
 * @param {string} options.key What a request that changes or stops the server has to prove it
 *   knows, and what the server proves in its answer.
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
      // A browser says where a request comes from. A page of another site cannot read the
      // stream, and is not let hold it open either: it would count as a page showing the list.
      const isOwnPage = isSameSite(request, origin);
      if (!isOwnPage) {
        sendText(response, 403, 'Forbidden');
        return;
      }
      openStream(request, response);
      return;
    }
    if (!KEYED_ROUTES.includes(route)) {
      sendText(response, 404, 'Not found');
      return;
    }
    // A browser names the page a request comes from, and no page has the key: only a script does.
    const isFromScript = request.headers.origin === undefined;
    const nonce = request.headers[NONCE_HEADER];
    const isProven =
      isFromScript &&
      typeof nonce === 'string' &&
      NONCE_PATTERN.test(nonce) &&
      isSameText(request.headers[PROOF_HEADER], buildRequestProof(options.key, { route, nonce }));
    if (!isProven) {
      request.resume();
      sendText(response, 403, 'Forbidden');
      return;
    }
    const answer = await answerScript(route, request);
    // Once the answer has left: stopping ends every connection, this one included.
    if (route === 'POST /stop') {
      response.on('finish', () => {
        stop().catch(() => {});
      });
    }
    response.writeHead(answer.status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      [PROOF_HEADER]: buildAnswerProof(options.key, {
        nonce,
        status: answer.status,
        body: answer.body,
      }),
    });
    response.end(answer.body);
  }

  /**
   * What the script is answered: the server's state, or what is wrong with the list it sent.
   * @param {string} route
   * @param {import('node:http').IncomingMessage} request
   * @returns {Promise<{ status: number, body: string }>}
   */
  async function answerScript(route, request) {
    if (route !== 'POST /list') {
      request.resume();
      return { status: 200, body: JSON.stringify(getState()) };
    }
    const body = await readBody(request, BODY_MAX_BYTES);
    if (body === null) {
      return { status: 413, body: JSON.stringify({ problem: 'The list is too large to show.' }) };
    }
    let list;
    try {
      // Checked again here: what a socket hands over is not known to be what preview.mjs read.
      list = readPreview(body);
    } catch (error) {
      const problem = error instanceof Error ? error.message : 'Not a list.';
      return { status: 400, body: JSON.stringify({ problem }) };
    }
    preview = list;
    const event = buildListEvent(list);
    for (const page of [...pages]) {
      sendEvent(page, event);
    }
    resetIdleTimer();
    return { status: 200, body: JSON.stringify(getState()) };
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
    const oldestPage = pages.values().next().value;
    const isOverLimit = pages.size > PAGE_LIMIT && oldestPage !== undefined;
    if (isOverLimit) {
      stopPage(oldestPage);
    }
  }

  /**
   * Sends a page an event. A page that has not yet read what the list before left for it is let
   * go of, so nothing piles up for it; a real page comes back by itself and gets the list as it
   * is then. What this write returns says nothing of the page: a long list is more than a
   * stream holds at once, however fast its reader.
   * @param {import('node:http').ServerResponse} page
   * @param {string} event
   */
  function sendEvent(page, event) {
    const isBehind = page.writableNeedDrain;
    if (isBehind) {
      stopPage(page);
      return;
    }
    page.write(event);
  }

  /** @param {import('node:http').ServerResponse} page */
  function stopPage(page) {
    pages.delete(page);
    page.end();
  }

  async function stop() {
    if (isStopped) {
      return;
    }
    isStopped = true;
    stopIdleTimer();
    for (const page of [...pages]) {
      stopPage(page);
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
 * Asks a preview server on this machine something, proving the key without sending it. Null when
 * nothing answers there, or when what answers does not prove the key back: it is not that
 * server, and nothing it said is believed.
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
  const nonce = randomBytes(32).toString('base64url');
  let response;
  let body;
  try {
    response = await fetch(`http://localhost:${request.port}${path}`, {
      method,
      headers: {
        [NONCE_HEADER]: nonce,
        [PROOF_HEADER]: buildRequestProof(request.key, { route: request.route, nonce }),
        'Content-Type': 'application/json',
      },
      body: request.body,
      redirect: 'error',
      signal: AbortSignal.timeout(request.timeoutMilliseconds),
    });
    body = await response.text();
  } catch {
    return null;
  }
  const isProven = isSameText(
    response.headers.get(PROOF_HEADER),
    buildAnswerProof(request.key, { nonce, status: response.status, body }),
  );
  if (!isProven) {
    return null;
  }
  if (response.status === 200) {
    const state = readState(body);
    return state === null ? null : { state };
  }
  return { problem: readProblem(body) };
}

/**
 * What a request to change or stop the server carries: only who holds the key can work it out.
 * @param {string} key
 * @param {{ route: string, nonce: string }} request
 */
function buildRequestProof(key, request) {
  return hashWithKey(key, ['request', request.route, request.nonce]);
}

/**
 * What an answer carries: it is the server's, to this request, and says what it said.
 * @param {string} key
 * @param {{ nonce: string, status: number, body: string }} answer
 */
function buildAnswerProof(key, answer) {
  return hashWithKey(key, ['answer', answer.nonce, String(answer.status), answer.body]);
}

/**
 * @param {string} key
 * @param {string[]} parts None but the last holds a line break, so no two lists hash alike.
 */
function hashWithKey(key, parts) {
  return createHmac('sha256', key).update(parts.join('\n')).digest('base64url');
}

/**
 * Whether a request for the stream comes from the server's own page, or from no page at all.
 * @param {import('node:http').IncomingMessage} request
 * @param {string} origin
 */
function isSameSite(request, origin) {
  const requestOrigin = request.headers.origin;
  const site = request.headers['sec-fetch-site'];
  const isOwnOrigin = requestOrigin === undefined || requestOrigin === origin;
  const isOwnSite = site === undefined || site === 'same-origin' || site === 'none';
  return isOwnOrigin && isOwnSite;
}

/**
 * @param {string} text
 * @returns {string}
 */
function readProblem(text) {
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    answer = null;
  }
  const hasProblem = typeof answer?.problem === 'string';
  return hasProblem ? answer.problem.slice(0, 500) : 'The preview server did not take the list.';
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
