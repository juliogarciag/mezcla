import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import {
  isOwnHost,
  isSameText,
  PortTakenError,
  readBody,
  sendText,
  startLoopbackServer,
} from './loopback.mjs';
import { isUserToken } from './user-token.mjs';

/**
 * The one-time sign-in: a page on localhost that runs Apple's MusicKit script, lets the user sign
 * in to Apple Music and hands the Music User Token back to this process, which stores it. The
 * server listens on this machine only, for as long as the sign-in takes.
 */

const PAGE_DIRECTORY = new URL('../page/', import.meta.url);
// A sign-in's token is a few hundred bytes. More than this is not one.
const BODY_MAX_BYTES = 16 * 1024;
const PROBLEM_MAX_LENGTH = 500;

/** The sign-in's own port: one port, so the browser sees the same site each time. */
export const CONNECT_PORT = 8791;

/**
 * @typedef {object} ConnectServer
 * @property {string} url The address of the sign-in page.
 * @property {Promise<void>} signedIn Settles once the page's token has been stored.
 * @property {() => Promise<void>} stop
 */

/**
 * @param {object} options
 * @param {string} options.developerToken
 * @param {number} options.port 0 takes any free port.
 * @param {(userToken: string) => Promise<unknown>} options.saveUserToken
 *   Called once, with the token the page sends. The page is told it worked only after this has.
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

  /** @type {() => void} */
  let finishSignIn = () => {};
  /** @type {Promise<void>} */
  const signedIn = new Promise((resolve) => {
    finishSignIn = resolve;
  });
  let isSignedIn = false;
  let origin = '';

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function answerRequest(request, response) {
    // A page of another site, or a name that only resolves to this machine, is not this page.
    const isForThisServer = isOwnHost(request, origin);
    if (!isForThisServer) {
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
    const message = await readMessage(request, { origin, state });
    if (message === null) {
      sendText(response, 403, 'Forbidden');
      return;
    }
    if (route === 'POST /problem') {
      options.handleProblem(buildPrintableText(message.message));
      sendText(response, 204, '');
      return;
    }
    if (!isUserToken(message.userToken)) {
      sendText(response, 400, 'Not a Music User Token');
      return;
    }
    if (isSignedIn) {
      sendText(response, 409, 'Already signed in');
      return;
    }
    isSignedIn = true;
    try {
      await options.saveUserToken(message.userToken);
    } catch (error) {
      isSignedIn = false;
      throw error;
    }
    sendText(response, 204, '');
    finishSignIn();
  }

  let server;
  try {
    server = await startLoopbackServer(options.port, answerRequest);
  } catch (error) {
    if (error instanceof PortTakenError) {
      throw new Error(
        `Port ${error.port} is taken on this machine: another connect.mjs may still be waiting. Stop it, or pass --port <n>.`,
        { cause: error },
      );
    }
    throw error;
  }
  origin = server.origin;

  return { url: `${origin}/`, signedIn, stop: server.stop };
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
  const body = await readBody(request, BODY_MAX_BYTES);
  if (body === null) {
    return null;
  }
  let message;
  try {
    message = JSON.parse(body);
  } catch {
    return null;
  }
  const isObject = typeof message === 'object' && message !== null;
  const hasState = isObject && isSameText(message.state, expected.state);
  return hasState ? message : null;
}

/**
 * What a page sent, made safe to print: one short line with no control characters, so it cannot
 * move the cursor, clear the screen or pass for another line of the script's output.
 * @param {unknown} value
 */
function buildPrintableText(value) {
  return (
    String(value)
      // Everything but printable ASCII and the letters past it: no control character is left.
      .replace(/[^\x20-\x7e\u00a1-\uffff]/g, ' ')
      .slice(0, PROBLEM_MAX_LENGTH)
  );
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {string} contentType
 * @param {string} body
 */
function sendFile(response, contentType, body) {
  // The page holds a developer token: no cache keeps it, and no other site frames it. No
  // Referrer-Policy: Apple's sign-in window reads its referrer to know which page to hand the
  // token back to.
  response.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
  response.end(body);
}
