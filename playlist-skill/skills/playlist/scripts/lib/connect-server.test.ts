import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { startConnectServer } from './connect-server.mjs';
import { readUserToken, writeUserToken } from './user-token.mjs';

type ConnectServer = Awaited<ReturnType<typeof startConnectServer>>;

const servers: ConnectServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

describe('startConnectServer', () => {
  it('serves the sign-in page with the developer token and Apple’s script, uncached', async () => {
    const connection = await startServer();

    const response = await fetch(connection.server.url);
    const html = await response.text();

    expect(new URL(connection.server.url).hostname).toBe('localhost');
    expect(response.headers.get('cache-control')).toBe('no-store');
    // Apple's sign-in window needs the page's origin as its referrer to give the token back.
    expect(response.headers.get('referrer-policy')).toBeNull();
    expect(html).toContain('"developerToken":"developer.token.stub"');
    expect(html).toContain('https://js-cdn.music.apple.com/musickit/v3/musickit.js');
    const script = await fetch(new URL('/connect.js', connection.server.url));
    expect(script.headers.get('content-type')).toContain('text/javascript');
    expect(await script.text()).toContain('authorize()');
  });

  it('takes the token the page posts with the state the page was given', async () => {
    const connection = await startServer();
    const state = await readState(connection.server);

    const response = await sendMessage(connection.server, '/token', {
      state,
      userToken: 'user-token-stub',
    });

    expect(response.status).toBe(204);
    expect(await connection.server.userToken).toBe('user-token-stub');
  });

  it('refuses a token without the state, from another origin, or for another host', async () => {
    const connection = await startServer();
    const state = await readState(connection.server);
    const message = { state, userToken: 'user-token-stub' };

    const wrongState = await sendMessage(connection.server, '/token', { ...message, state: 'x' });
    const otherOrigin = await sendMessage(connection.server, '/token', message, {
      Origin: 'https://example.com',
    });
    const noOrigin = await fetch(new URL('/token', connection.server.url), {
      method: 'POST',
      body: JSON.stringify(message),
    });
    // The same server reached under the loopback address: not the name the page was served on.
    const otherHost = await fetch(connection.server.url.replace('localhost', '127.0.0.1'));
    const notToken = await sendMessage(connection.server, '/token', { state, userToken: 'a b' });

    expect(wrongState.status).toBe(403);
    expect(otherOrigin.status).toBe(403);
    expect(noOrigin.status).toBe(403);
    expect(otherHost.status).toBe(403);
    expect(notToken.status).toBe(400);
  });

  it('passes on what the page says went wrong', async () => {
    const connection = await startServer();
    const state = await readState(connection.server);

    await sendMessage(connection.server, '/problem', { state, message: 'Apple said no' });

    expect(connection.problems).toEqual(['Apple said no']);
  });
});

describe('writeUserToken', () => {
  it('stores the sign-in in a file only the user can read', async () => {
    const configDirectory = join(await mkdtemp(join(tmpdir(), 'mezcla-token-')), 'mezcla');

    const userTokenPath = await writeUserToken(configDirectory, {
      userToken: 'user-token-stub',
      connectedAt: 1_700_000_000_000,
    });

    expect((await stat(userTokenPath)).mode & 0o777).toBe(0o600);
    expect((await stat(configDirectory)).mode & 0o777).toBe(0o700);
    expect(await readUserToken(configDirectory)).toEqual({
      userToken: 'user-token-stub',
      connectedAt: 1_700_000_000_000,
    });
    expect(await readFile(userTokenPath, 'utf8')).toContain('user-token-stub');
  });

  it('reads nothing where there is no sign-in', async () => {
    expect(await readUserToken(await mkdtemp(join(tmpdir(), 'mezcla-token-')))).toBeNull();
  });
});

// ---- Helpers ----

async function startServer(): Promise<{ server: ConnectServer; problems: string[] }> {
  const problems: string[] = [];
  const server = await startConnectServer({
    developerToken: 'developer.token.stub',
    port: 0,
    handleProblem: (message: string) => problems.push(message),
  });
  servers.push(server);
  return { server, problems };
}

async function readState(server: ConnectServer): Promise<string> {
  const html = await (await fetch(server.url)).text();
  const state = /"state":"([^"]+)"/.exec(html)?.[1];
  expect(state).toBeDefined();
  return state as string;
}

function sendMessage(
  server: ConnectServer,
  path: string,
  message: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(new URL(path, server.url), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: new URL(server.url).origin,
      ...headers,
    },
    body: JSON.stringify(message),
  });
}
