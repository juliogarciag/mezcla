import { describe, expect, it } from 'vitest';

import { fetchAppleMusic } from './apple-music-api.mjs';
import { checkDeveloperToken, checkSignIn } from './sign-in-check.mjs';

const DAY = 24 * 60 * 60 * 1000;

describe('checkSignIn', () => {
  it('reports a working sign-in with both tokens sent to Apple and neither in the report', async () => {
    const apple = makeAppleStub({});

    const result = await checkSignIn({
      session: makeSession(apple.fetchApple),
      connectedAt: 0,
      timestamp: 3 * DAY,
      shouldCreateFolder: false,
    });

    expect(result.isWorking).toBe(true);
    expect(result.lines[0]).toContain('Signed in 3.0 days ago');
    expect(result.lines[1]).toContain('opaque');
    expect(result.lines).toContain('GET /v1/me/storefront → 200 (storefront: pe)');
    expect(result.lines.join('\n')).toContain('first result: Billie Jean by Michael Jackson');
    expect(result.lines.join('\n')).not.toContain('user-token-stub');
    expect(result.lines.join('\n')).not.toContain('developer.token.stub');
    expect(
      apple.requests.every((request) => request.url.origin === 'https://api.music.apple.com'),
    ).toBe(true);
    expect(apple.requests.every((request) => request.userToken === 'user-token-stub')).toBe(true);
    expect(apple.requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('reports a sign-in Apple refuses, with Apple’s words', async () => {
    const apple = makeAppleStub({ isRefused: true });

    const result = await checkSignIn({
      session: makeSession(apple.fetchApple),
      connectedAt: 0,
      timestamp: DAY,
      shouldCreateFolder: true,
    });

    expect(result.isWorking).toBe(false);
    expect(result.lines).toContain(
      'GET /v1/me/storefront → 403: 40300 / Invalid authentication (storefront: none)',
    );
    expect(apple.requests).toHaveLength(1);
  });

  it('creates the folder only when asked and the library has none', async () => {
    const withFolder = makeAppleStub({ folderNames: ['Mezcla'] });
    await checkSignIn({
      session: makeSession(withFolder.fetchApple),
      connectedAt: 0,
      timestamp: DAY,
      shouldCreateFolder: true,
    });
    expect(withFolder.requests.some((request) => request.method === 'POST')).toBe(false);

    const withoutFolder = makeAppleStub({ folderNames: ['Other'] });
    const result = await checkSignIn({
      session: makeSession(withoutFolder.fetchApple),
      connectedAt: 0,
      timestamp: DAY,
      shouldCreateFolder: true,
    });
    const created = withoutFolder.requests.find((request) => request.method === 'POST');
    expect(created?.url.pathname).toBe('/v1/me/library/playlist-folders');
    expect(created?.body).toEqual({ attributes: { name: 'mezcla' } });
    expect(result.lines).toContain('POST /v1/me/library/playlist-folders → 201 (folder created)');
  });

  it('reads the end date of a token that carries one', async () => {
    const claims = Buffer.from(JSON.stringify({ iat: 0, exp: 86_400 })).toString('base64url');
    const apple = makeAppleStub({});

    const result = await checkSignIn({
      session: { ...makeSession(apple.fetchApple), userToken: `header.${claims}.signature` },
      connectedAt: 0,
      timestamp: DAY,
      shouldCreateFolder: false,
    });

    expect(result.lines[1]).toContain('ends 1970-01-02T00:00:00.000Z');
  });
});

describe('checkDeveloperToken', () => {
  it('asks Apple with the developer token alone, and reports a refusal in Apple’s words', async () => {
    const accepted = makeAppleStub({});
    const refused = makeAppleStub({ isRefused: true });

    const acceptedCheck = await checkDeveloperToken({
      developerToken: 'developer.token.stub',
      fetchApple: accepted.fetchApple,
    });
    const refusedCheck = await checkDeveloperToken({
      developerToken: 'developer.token.stub',
      fetchApple: refused.fetchApple,
    });

    expect(acceptedCheck.isAccepted).toBe(true);
    expect(accepted.requests[0]?.url.href).toBe('https://api.music.apple.com/v1/storefronts/us');
    expect(accepted.requests[0]?.userToken).toBeNull();
    expect(refusedCheck.isAccepted).toBe(false);
    expect(refusedCheck.line).toContain('→ 403: 40300 / Invalid authentication');
    expect(refusedCheck.line).not.toContain('developer.token.stub');
  });
});

describe('fetchAppleMusic', () => {
  it('refuses to send the tokens anywhere but Apple’s API', async () => {
    const apple = makeAppleStub({});

    await expect(
      fetchAppleMusic(makeSession(apple.fetchApple), 'https://example.com/v1/me/storefront'),
    ).rejects.toThrow('Refused to send Apple Music tokens');
    expect(apple.requests).toHaveLength(0);
  });
});

// ---- Helpers ----

interface AppleRequest {
  url: URL;
  method: string;
  userToken: string | null;
  body: unknown;
}

function makeSession(fetchApple: typeof fetch) {
  return { developerToken: 'developer.token.stub', userToken: 'user-token-stub', fetchApple };
}

// A stand-in for Apple's API: answers what the check asks, and keeps what it was sent.
function makeAppleStub(options: { isRefused?: boolean; folderNames?: string[] }) {
  const requests: AppleRequest[] = [];
  const folders = (options.folderNames ?? []).map((name, index) => ({
    id: `p.folder${index}`,
    attributes: { name },
  }));
  const fetchApple = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    requests.push({
      url,
      method,
      userToken: headers.get('Music-User-Token'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    });
    if (options.isRefused === true) {
      return Response.json(
        { errors: [{ code: '40300', title: 'Invalid authentication' }] },
        { status: 403 },
      );
    }
    if (method === 'POST') {
      return Response.json({ data: [{ id: 'p.created' }] }, { status: 201 });
    }
    if (url.pathname === '/v1/storefronts/us') {
      return Response.json({ data: [{ id: 'us' }] });
    }
    if (url.pathname === '/v1/me/storefront') {
      return Response.json({ data: [{ id: 'pe' }] });
    }
    if (url.pathname === '/v1/catalog/pe/search') {
      const attributes = { name: 'Billie Jean', artistName: 'Michael Jackson' };
      return Response.json({ results: { songs: { data: [{ id: '1', attributes }] } } });
    }
    if (url.pathname === '/v1/me/library/playlists') {
      return Response.json({ data: [] });
    }
    if (url.searchParams.has('filter[identity]')) {
      return Response.json({ data: [{ id: 'p.playlistsroot' }] });
    }
    if (url.pathname.endsWith('/children')) {
      return Response.json({ data: folders });
    }
    return Response.json({ errors: [{ title: 'Not found' }] }, { status: 404 });
  }) as typeof fetch;
  return { requests, fetchApple };
}
