import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

/**
 * What the skill's two local servers share: the sign-in's (`connect-server.mjs`) and the preview
 * page's (`preview-server.mjs`). Each listens on this machine only, on both loopback addresses,
 * and answers only for its own host name.
 */

// `localhost` is both of these, and a browser may try either first: a server takes both, so no
// other process can answer on the one it left.
const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1'];

/** Thrown when a port to listen on is already somebody's. */
export class PortTakenError extends Error {
  /** @param {number} port */
  constructor(port) {
    super(`Port ${port} is taken on this machine.`);
    this.name = 'PortTakenError';
    this.port = port;
  }
}

/**
 * @typedef {(
 *   request: import('node:http').IncomingMessage,
 *   response: import('node:http').ServerResponse,
 * ) => Promise<void>} RequestAnswerer
 *
 * @typedef {object} LoopbackServer
 * @property {number} port
 * @property {string} origin `http://localhost:<port>`, the one origin the server answers for.
 * @property {() => Promise<void>} stop Ends every connection, the open ones included.
 */

/**
 * Listens on both loopback addresses, on the same port. Throws a PortTakenError when either
 * address has that port taken.
 * @param {number} port 0 takes any free port.
 * @param {RequestAnswerer} answerRequest
 * @returns {Promise<LoopbackServer>}
 */
export async function startLoopbackServer(port, answerRequest) {
  const servers = LOOPBACK_ADDRESSES.map(() =>
    createServer((request, response) => {
      // A request that breaks off, or anything else that fails, ends that request and no more.
      answerRequest(request, response).catch(() => {
        if (!response.headersSent) {
          sendText(response, 500, 'The script could not take this');
        }
        response.end();
      });
    }),
  );
  let takenPort;
  try {
    takenPort = await startListening(servers[0], { port, address: '127.0.0.1' });
    await startSecondListening(servers[1], takenPort);
  } catch (error) {
    await stopServers(servers);
    throw error;
  }
  // `localhost`, not the address: a name is what Apple's sign-in is most likely to accept, and
  // one name is one origin for a browser.
  return {
    port: takenPort,
    origin: `http://localhost:${takenPort}`,
    stop: () => stopServers(servers),
  };
}

/**
 * Whether a request names the server's own host: a page of another site, or a name that only
 * resolves to this machine, does not.
 * @param {import('node:http').IncomingMessage} request
 * @param {string} origin
 */
export function isOwnHost(request, origin) {
  return request.headers.host === new URL(origin).host;
}

/**
 * Whether a value is the text expected, compared in the same time whatever it holds.
 * @param {unknown} value
 * @param {string} expected
 */
export function isSameText(value, expected) {
  if (typeof value !== 'string') {
    return false;
  }
  const given = Buffer.from(value);
  const wanted = Buffer.from(expected);
  // By bytes: two texts of as many characters can differ in bytes, which the comparison refuses.
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/**
 * A request's body as text, or null when it is larger than a server takes. A body that is too
 * large is read to its end and kept nowhere, so the server can still answer the request.
 * @param {import('node:http').IncomingMessage} request
 * @param {number} maxBytes
 * @returns {Promise<string | null>}
 */
export async function readBody(request, maxBytes) {
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= maxBytes) {
      chunks.push(chunk);
    }
  }
  return size > maxBytes ? null : Buffer.concat(chunks).toString('utf8');
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {string} body
 */
export function sendText(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end(body);
}

/**
 * The second address, on the port the first one got. A machine with no IPv6 has no second
 * address for anyone to take.
 * @param {import('node:http').Server | undefined} server
 * @param {number} port
 */
async function startSecondListening(server, port) {
  try {
    await startListening(server, { port, address: '::1' });
  } catch (error) {
    const hasCode = error instanceof Error && 'code' in error;
    const code = hasCode ? error.code : '';
    const isUnavailable = code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT';
    if (!isUnavailable) {
      throw error;
    }
  }
}

/**
 * Listens on one loopback address and returns the port.
 * @param {import('node:http').Server | undefined} server
 * @param {{ port: number, address: string }} target
 * @returns {Promise<number>}
 */
function startListening(server, target) {
  return new Promise((resolve, reject) => {
    if (server === undefined) {
      reject(new Error('No server to start.'));
      return;
    }
    server.once('error', (error) => {
      const isTaken = 'code' in error && error.code === 'EADDRINUSE';
      reject(isTaken ? new PortTakenError(target.port) : error);
    });
    server.listen(target.port, target.address, () => {
      const address = server.address();
      const hasPort = typeof address === 'object' && address !== null;
      resolve(hasPort ? address.port : target.port);
    });
  });
}

/** @param {import('node:http').Server[]} servers */
async function stopServers(servers) {
  await Promise.all(
    servers.map(
      (server) =>
        new Promise((resolve) => {
          if (!server.listening) {
            resolve(undefined);
            return;
          }
          server.close(() => resolve(undefined));
          server.closeAllConnections();
        }),
    ),
  );
}
