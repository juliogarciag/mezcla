import { request as sendHttpRequest } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { startConnectServer } from './connect-server.mjs';

describe('startConnectServer', () => {
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.stop()));
  });

  it('serves the sign-in page with the developer token, uncached, and with no Referrer-Policy', async () => {
    const connection = await startServer();

    const response = await fetch(connection.server.url);
    const html = await response.text();

    expect(new URL(connection.server.url).hostname).toBe('localhost');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    // Apple's sign-in window needs the page's origin as its referrer to give the token back.
    expect(response.headers.get('referrer-policy')).toBeNull();
    expect(html).toContain('"developerToken":"developer.token.stub"');
    const script = await fetch(new URL('/connect.js', connection.server.url));
    expect(script.headers.get('content-type')).toContain('text/javascript');
    const scriptText = await script.text();
    expect(scriptText).toContain('https://js-cdn.music.apple.com/musickit/v3/musickit.js');
    expect(scriptText).toContain('authorize()');
  });

  it('listens on both loopback addresses, so no other process can answer for localhost', async () => {
    const connection = await startServer();
    const port = new URL(connection.server.url).port;

    const overIpv4 = await requestPage('127.0.0.1', port);
    const overIpv6 = await requestPage('::1', port);

    expect(overIpv4).toBe(200);
    expect(overIpv6).toBe(200);
  });

  it('says in words that the port is taken', async () => {
    const connection = await startServer();
    const port = Number(new URL(connection.server.url).port);

    await expect(startServer(port)).rejects.toThrow(`Port ${port} is taken`);
  });

  it('stores the token the page posts with its state, once, before telling the page', async () => {
    const connection = await startServer();
    const state = await readState(connection.server);
    const message = { state, userToken: 'user-token-stub' };

    const response = await sendMessage(connection.server, { path: '/token', message });
    const again = await sendMessage(connection.server, { path: '/token', message });

    expect(response.status).toBe(204);
    expect(again.status).toBe(409);
    await connection.server.signedIn;
    expect(connection.savedTokens).toEqual(['user-token-stub']);
  });

  it('tells the page when the token could not be stored, and takes the next one', async () => {
    const connection = await startServer();
    const state = await readState(connection.server);
    const message = { state, userToken: 'user-token-stub' };
    connection.failures.push(new Error('disk full'));

    const failed = await sendMessage(connection.server, { path: '/token', message });
    const retried = await sendMessage(connection.server, { path: '/token', message });

    expect(failed.status).toBe(500);
    expect(retried.status).toBe(204);
    expect(connection.savedTokens).toEqual(['user-token-stub']);
  });

  it('refuses a token without the state, from another origin, for another host, or too large', async () => {
    const connection = await startServer();
    const state = await readState(connection.server);
    const message = { state, userToken: 'user-token-stub' };
    const server = connection.server;

    const wrongState = await sendMessage(server, {
      path: '/token',
      message: { ...message, state: 'x' },
    });
    const otherOrigin = await sendMessage(server, {
      path: '/token',
      message,
      headers: { Origin: 'https://example.com' },
    });
    const noOrigin = await fetch(new URL('/token', server.url), {
      method: 'POST',
      body: JSON.stringify(message),
    });
    // The same server reached under the loopback address: not the name the page was served on.
    const otherHost = await fetch(server.url.replace('localhost', '127.0.0.1'));
    const notToken = await sendMessage(server, {
      path: '/token',
      message: { state, userToken: 'a b' },
    });
    const tooLarge = await sendMessage(server, {
      path: '/token',
      message: { ...message, padding: 'x'.repeat(20 * 1024) },
    });

    expect(wrongState.status).toBe(403);
    expect(otherOrigin.status).toBe(403);
    expect(noOrigin.status).toBe(403);
    expect(otherHost.status).toBe(403);
    expect(notToken.status).toBe(400);
    expect(tooLarge.status).toBe(403);
    expect(connection.savedTokens).toEqual([]);
  });

  it('passes on what the page says went wrong, as one printable line, and only with the state', async () => {
    const connection = await startServer();
    const state = await readState(connection.server);
    const message = 'Apple said no\u001b]0;title\u0007\u001b[2J\nApple signed you in.';

    await sendMessage(connection.server, { path: '/problem', message: { state, message } });
    const forged = await sendMessage(connection.server, {
      path: '/problem',
      message: { state: 'x', message: 'forged' },
    });

    expect(forged.status).toBe(403);
    expect(connection.problems).toEqual(['Apple said no ]0;title  [2J Apple signed you in.']);
  });

  it('survives a request that breaks off, and still takes the sign-in', async () => {
    const connection = await startServer();
    const state = await readState(connection.server);
    const url = new URL('/token', connection.server.url);

    await new Promise<void>((resolve) => {
      const broken = sendHttpRequest(url, {
        method: 'POST',
        headers: { Origin: url.origin, 'Content-Length': '100' },
      });
      broken.on('error', () => resolve());
      broken.write('{"s', () => {
        broken.destroy();
        resolve();
      });
    });
    const response = await sendMessage(connection.server, {
      path: '/token',
      message: { state, userToken: 'user-token-stub' },
    });

    expect(response.status).toBe(204);
  });
});

// ---- Helpers ----

type ConnectServer = Awaited<ReturnType<typeof startConnectServer>>;

interface Connection {
  server: ConnectServer;
  problems: string[];
  savedTokens: string[];
  // What the next saves fail with, first in first out.
  failures: Error[];
}

const servers: ConnectServer[] = [];

async function startServer(port = 0): Promise<Connection> {
  const problems: string[] = [];
  const savedTokens: string[] = [];
  const failures: Error[] = [];
  const server = await startConnectServer({
    developerToken: 'developer.token.stub',
    port,
    saveUserToken: async (userToken: string) => {
      const failure = failures.shift();
      if (failure !== undefined) {
        throw failure;
      }
      savedTokens.push(userToken);
    },
    handleProblem: (message: string) => problems.push(message),
  });
  servers.push(server);
  return { server, problems, savedTokens, failures };
}

async function readState(server: ConnectServer): Promise<string> {
  const html = await (await fetch(server.url)).text();
  const state = /"state":"([^"]+)"/.exec(html)?.[1];
  expect(state).toBeDefined();
  return state as string;
}

function sendMessage(
  server: ConnectServer,
  options: { path: string; message: unknown; headers?: Record<string, string> },
): Promise<Response> {
  return fetch(new URL(options.path, server.url), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: new URL(server.url).origin,
      ...options.headers,
    },
    body: JSON.stringify(options.message),
  });
}

// The page's status when asked for at one loopback address, under the name it is served on.
function requestPage(address: string, port: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const pageRequest = sendHttpRequest(
      { host: address, port, path: '/', headers: { Host: `localhost:${port}` } },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    );
    pageRequest.on('error', reject);
    pageRequest.end();
  });
}
