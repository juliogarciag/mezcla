import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

import { isUserToken } from './user-token.mjs';

/**
 * The one-time sign-in: a page on localhost that runs Apple's MusicKit script, lets the user sign
 * in to Apple Music and hands the Music User Token back to this process, which stores it. The
 * server listens on this machine only, for as long as the sign-in takes.
 */

const PAGE_DIRECTORY = new URL('../page/', import.meta.url);
// A sign-in's token is a few hundred bytes. More than this is not one.
const BODY_MAX_BYTES = 16 * 1024;

/**
 * @typedef {object} ConnectServer
 * @property {string} url The address of the sign-in page.
 * @property {Promise<string>} userToken The token the page sends, once.
 * @property {() => Promise<void>} stop
 */

/**
 * @param {object} options
 * @param {string} options.developerToken
 * @param {number} options.port 0 takes any free port.
 * @param {(message: string) => void} options.handleProblem
 *   Called with what the page says went wrong: MusicKit's own words, never a token.
 * @returns {Promise<ConnectServer>}
 */
export async function startConnectServer(options) {
  // The page sends this back with the token, so nothing but the page this process served, in the
  // browser it opened, can hand it a token.
  const state = randomBytes(32).toString('base64url');
  const html = (await readFile(new URL('connect.html', PAGE_DIRECTORY), 'utf8')).replace(
    '__SESSION__',
    JSON.stringify({ developerToken: options.developerToken, state }),
  );
  const script = await readFile(new URL('connect.js', PAGE_DIRECTORY), 'utf8');

  /** @type {(userToken: string) => void} */
  let giveUserToken;
  const userToken = new Promise((resolve) => {
    giveUserToken = resolve;
  });
  let origin = '';

  const server = createServer((request, response) => {
    // A page of another site, or a name that only resolves to this machine, is not this page.
    const isOwnHost = request.headers.host === new URL(origin).host;
    if (!isOwnHost) {
      sendText(response, 403, 'Forbidden');
      return;
    }
    const route = `${request.method} ${request.url}`;
    if (route === 'GET /') {
      sendFile(response, 'text/html; charset=utf-8', html);
      return;
    }
    if (route === 'GET /connect.js') {
      sendFile(response, 'text/javascript; charset=utf-8', script);
      return;
    }
    const isMessage = route === 'POST /token' || route === 'POST /problem';
    if (!isMessage) {
      sendText(response, 404, 'Not found');
      return;
    }
    readMessage(request, { origin, state }).then((message) => {
      if (message === null) {
        sendText(response, 403, 'Forbidden');
        return;
      }
      if (route === 'POST /problem') {
        options.handleProblem(String(message.message).slice(0, 500));
        sendText(response, 204, '');
        return;
      }
      if (!isUserToken(message.userToken)) {
        sendText(response, 400, 'Not a Music User Token');
        return;
      }
      sendText(response, 204, '');
      giveUserToken(message.userToken);
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    // The loopback address only: nothing else on the network reaches the page.
    server.listen(options.port, '127.0.0.1', () => resolve(undefined));
  });
  const address = server.address();
  const hasPort = typeof address === 'object' && address !== null;
  const port = hasPort ? address.port : options.port;
  // `localhost`, not the address: a name is what Apple's sign-in is most likely to accept.
  origin = `http://localhost:${port}`;

  return {
    url: `${origin}/`,
    userToken,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/**
 * The JSON a POST from the sign-in page carries, or null when the request is not from that page:
 * another origin sent it, or it does not hold the state this process put in the page.
 * @param {import('node:http').IncomingMessage} request
 * @param {{ origin: string, state: string }} expected
 * @returns {Promise<Record<string, unknown> | null>}
 */
async function readMessage(request, expected) {
  const isOwnOrigin = request.headers.origin === expected.origin;
  if (!isOwnOrigin) {
    request.resume();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > BODY_MAX_BYTES) {
      return null;
    }
    chunks.push(chunk);
  }
  let message;
  try {
    message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
  const hasState =
    typeof message === 'object' && message !== null && isSameText(message.state, expected.state);
  return hasState ? message : null;
}

/**
 * @param {unknown} value
 * @param {string} expected
 */
function isSameText(value, expected) {
  const isSameLength = typeof value === 'string' && value.length === expected.length;
  return isSameLength && timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {string} contentType
 * @param {string} body
 */
function sendFile(response, contentType, body) {
  // The page holds a developer token: no cache keeps it. No Referrer-Policy: Apple's sign-in
  // window reads its referrer to know which page to hand the token back to.
  response.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {string} body
 */
function sendText(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end(body);
}
