import { describe, expect, it } from 'vitest';

import { fetchAppleMusic } from './apple-music-api.mjs';
import { type AppleRequest, makeAppleStub } from './apple-stub.ts';
import { checkDeveloperToken, checkSignIn } from './sign-in-check.mjs';

describe('checkSignIn', () => {
  it('reports a working sign-in, reading only, with both tokens sent to Apple and neither reported', async () => {
    const apple = makeAppleStub(answerLibrary);

    const result = await checkSignIn({
      session: apple.session,
      connectedAt: 0,
      timestamp: 3 * DAY,
    });

    expect(result.isWorking).toBe(true);
    expect(result.lines).toEqual([
      'Signed in 3.0 days ago (1970-01-01T00:00:00.000Z).',
      'Your storefront: pe.',
      'A catalog search: found Billie Jean by Michael Jackson.',
      'Your library: answered.',
      'The mezcla folder: not there yet: the first save creates it.',
      'The sign-in works from a script: Apple answered the catalog and the library.',
    ]);
    expect(result.lines.join('\n')).not.toContain('token');
    for (const request of apple.requests) {
      expect(request.url.origin).toBe('https://api.music.apple.com');
      expect(request.userToken).toBe('user-token-stub');
      expect(request.method).toBe('GET');
    }
  });

  it('stops at a sign-in Apple refuses, and says to connect again', async () => {
    const apple = makeAppleStub(() => new Response(null, { status: 403 }));

    const result = await checkSignIn({ session: apple.session, connectedAt: 0, timestamp: DAY });

    expect(result.isWorking).toBe(false);
    expect(result.lines[1]).toContain('Your storefront: failed.');
    expect(result.lines[1]).toContain('Run connect.mjs to sign in again');
    expect(apple.requests).toHaveLength(1);
  });

  it('does not call a sign-in working when the library does not answer', async () => {
    const apple = makeAppleStub((request) =>
      request.url.pathname.startsWith('/v1/me/library')
        ? Response.json({ errors: [{ title: 'Server Error' }] }, { status: 500 })
        : answerLibrary(request),
    );

    const result = await checkSignIn({ session: apple.session, connectedAt: 0, timestamp: DAY });

    expect(result.isWorking).toBe(false);
    expect(result.lines).toContain(
      'Your library: failed. Apple Music answered 500 to GET /v1/me/library/playlists: Server Error',
    );
  });
});

describe('checkDeveloperToken', () => {
  it('asks Apple with the developer token alone', async () => {
    const apple = makeAppleStub(answerLibrary);

    const check = await checkDeveloperToken({
      developerToken: 'developer.token.stub',
      fetchApple: apple.session.fetchApple,
    });

    expect(check).toMatchObject({ isAccepted: true, isRefused: false });
    expect(apple.requests[0]?.url.href).toBe('https://api.music.apple.com/v1/storefronts/us');
    expect(apple.requests[0]?.userToken).toBeNull();
  });

  it('tells a refusal, in Apple’s words, from Apple being out of reach', async () => {
    const refused = makeAppleStub(() =>
      Response.json(
        { errors: [{ code: '40300', title: 'Invalid authentication' }] },
        { status: 403 },
      ),
    );
    const busy = makeAppleStub(() => new Response(null, { status: 503 }));
    const unreachable = makeAppleStub(() => {
      throw new Error('no network');
    });
    const options = { developerToken: 'developer.token.stub' };

    const refusedCheck = await checkDeveloperToken({
      ...options,
      fetchApple: refused.session.fetchApple,
    });
    const busyCheck = await checkDeveloperToken({
      ...options,
      fetchApple: busy.session.fetchApple,
    });
    const unreachableCheck = await checkDeveloperToken({
      ...options,
      fetchApple: unreachable.session.fetchApple,
    });

    expect(refusedCheck).toMatchObject({ isAccepted: false, isRefused: true });
    expect(refusedCheck.line).toContain('status 403 (40300 / Invalid authentication)');
    expect(refusedCheck.line).not.toContain('developer.token.stub');
    expect(busyCheck).toMatchObject({ isAccepted: false, isRefused: false });
    expect(unreachableCheck).toMatchObject({ isAccepted: false, isRefused: false });
    expect(unreachableCheck.line).toContain('could not be reached');
  });
});

describe('fetchAppleMusic', () => {
  it('refuses to send the tokens anywhere but Apple’s API', async () => {
    const apple = makeAppleStub(answerLibrary);

    await expect(
      fetchAppleMusic(apple.session, 'https://example.com/v1/me/storefront'),
    ).rejects.toThrow('Refused to send Apple Music tokens');
    await expect(fetchAppleMusic(apple.session, '//example.com/v1/me')).rejects.toThrow(
      'Refused to send Apple Music tokens',
    );
    expect(apple.requests).toHaveLength(0);
  });

  it('follows no redirect, which would carry the user token elsewhere, and gives up on a request Apple leaves hanging', async () => {
    const apple = makeAppleStub(answerLibrary);

    await fetchAppleMusic(apple.session, '/v1/me/storefront');

    expect(apple.requests[0]?.redirect).toBe('error');
    expect(apple.requests[0]?.hasTimeout).toBe(true);
  });
});

// ---- Helpers ----

const DAY = 24 * 60 * 60 * 1000;

// A library with no folders, in a storefront whose catalog has one song.
function answerLibrary(request: AppleRequest): Response | undefined {
  const path = request.url.pathname;
  if (path === '/v1/storefronts/us') {
    return Response.json({ data: [{ id: 'us' }] });
  }
  if (path === '/v1/me/storefront') {
    return Response.json({ data: [{ id: 'pe' }] });
  }
  if (path === '/v1/catalog/pe/search') {
    const attributes = { name: 'Billie Jean', artistName: 'Michael Jackson' };
    return Response.json({ results: { songs: { data: [{ id: '1', attributes }] } } });
  }
  if (path === '/v1/me/library/playlists') {
    return Response.json({ data: [] });
  }
  return undefined;
}
