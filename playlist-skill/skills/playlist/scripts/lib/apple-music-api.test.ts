import { describe, expect, it } from 'vitest';

import { requestAppleMusic } from './apple-music-api.mjs';
import { makeAppleStub } from './apple-stub.ts';

describe('requestAppleMusic', () => {
  it('sends both tokens to Apple, follows no redirect and gives up on a request left hanging', async () => {
    const apple = makeAppleStub(() => Response.json({ data: [] }));

    expect(await requestAppleMusic(apple.session, '/v1/me/storefront')).toEqual({ data: [] });

    expect(apple.requests[0]).toMatchObject({
      method: 'GET',
      developerToken: 'Bearer developer.token.stub',
      userToken: 'user-token-stub',
      // A redirect would carry the user token to wherever it points.
      redirect: 'error',
      hasTimeout: true,
    });
    expect(apple.requests[0]?.url.href).toBe('https://api.music.apple.com/v1/me/storefront');
  });

  it('refuses to send the tokens anywhere but Apple’s API, and says so', async () => {
    const apple = makeAppleStub(() => Response.json({}));

    await expect(
      requestAppleMusic(apple.session, 'https://example.com/v1/me/storefront'),
    ).rejects.toThrow('Refused to send Apple Music tokens to https://example.com');
    await expect(requestAppleMusic(apple.session, '//example.com/v1/me')).rejects.toThrow(
      'Refused to send Apple Music tokens',
    );
    expect(apple.requests).toHaveLength(0);
  });

  it('posts a body as JSON, and takes a success with nothing in it', async () => {
    const apple = makeAppleStub(() => new Response(null, { status: 204 }));

    expect(await requestAppleMusic(apple.session, '/v1/me/library', { body: { a: 1 } })).toBeNull();

    expect(apple.requests[0]).toMatchObject({ method: 'POST', body: { a: 1 } });
  });

  it('fails on a success that is not JSON: that is not a miss', async () => {
    const apple = makeAppleStub(() => new Response('<html>'));

    await expect(requestAppleMusic(apple.session, '/v1/me/storefront')).rejects.toThrow(
      'gave an answer to GET /v1/me/storefront that is not JSON',
    );
  });

  it('names the request Apple refused and what Apple said, on a 403', async () => {
    const apple = makeAppleStub(() =>
      Response.json({ errors: [{ code: '40300', title: 'Forbidden' }] }, { status: 403 }),
    );

    await expect(
      requestAppleMusic(apple.session, '/v1/me/library/playlists', { body: {} }),
    ).rejects.toThrow('status 403 to POST /v1/me/library/playlists: 40300 / Forbidden');
  });

  it('answers null to a 404 only when asked to', async () => {
    const apple = makeAppleStub(() => undefined);

    expect(await requestAppleMusic(apple.session, '/v1/x', { isMissingAllowed: true })).toBeNull();
    await expect(requestAppleMusic(apple.session, '/v1/x')).rejects.toThrow(
      'Apple Music answered 404 to GET /v1/x: Not found',
    );
  });
});
