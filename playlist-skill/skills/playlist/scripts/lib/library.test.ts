import { describe, expect, it } from 'vitest';

import { type AppleRequest, makeAppleStub } from './apple-stub.ts';
import { buildSaveReport, readPlaylist } from './library.mjs';

describe('readPlaylist', () => {
  it('reads a name, a description and catalog ids', () => {
    expect(readPlaylist(JSON.stringify({ ...PLAYLIST, name: ' Sunday ' }))).toEqual(PLAYLIST);
    expect(readPlaylist('{ "name": "Sunday", "trackIds": ["111"] }').description).toBe('');
  });

  it('says what is wrong with anything else', () => {
    expect(() => readPlaylist('not json')).toThrow('not valid JSON');
    expect(() => readPlaylist('{ "trackIds": ["1"] }')).toThrow('needs a "name"');
    expect(() => readPlaylist('{ "name": "a", "trackIds": [] }')).toThrow('"trackIds" is a list');
    expect(() => readPlaylist('{ "name": "a", "description": 5, "trackIds": ["1"] }')).toThrow(
      '"description" is text',
    );
    expect(() => readPlaylist('{ "name": "a", "trackIds": ["1", "../me"] }')).toThrow(
      'Track 2 is not a catalog id',
    );
    expect(() => readPlaylist('{ "name": "a", "trackIds": [12] }')).toThrow('Track 1 is not');
  });
});

describe('buildSaveReport', () => {
  it('saves into the mezcla folder the library has, found on a later page', async () => {
    const apple = makeAppleStub((request) => {
      if (request.method === 'POST') {
        return Response.json({ data: [{ id: 'p.new' }] }, { status: 201 });
      }
      if (request.url.searchParams.get('offset') === '25') {
        return Response.json({ data: [{ id: 'p.mezcla', attributes: { name: 'Mezcla' } }] });
      }
      return Response.json({
        data: [{ id: 'p.other', attributes: { name: 'Other' } }],
        next: '/v1/me/library/playlist-folders?offset=25',
      });
    });

    const saved = await buildSaveReport(apple.session, PLAYLIST);

    expect(saved).toMatchObject({ playlistId: 'p.new', isFolderCreated: false });
    const posts = apple.requests.filter(isPost);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.url.pathname).toBe('/v1/me/library/playlists');
    expect(posts[0]?.body).toEqual({
      attributes: { name: 'Sunday', description: 'Slow ones' },
      relationships: {
        tracks: {
          data: [
            { id: '111', type: 'songs' },
            { id: '222', type: 'songs' },
          ],
        },
        parent: { data: [{ id: 'p.mezcla', type: 'library-playlist-folders' }] },
      },
    });
    for (const request of apple.requests) {
      expect(request.url.origin).toBe('https://api.music.apple.com');
      expect(request.userToken).toBe('user-token-stub');
    }
  });

  it('creates the folder when the library has none', async () => {
    const apple = makeAppleStub((request) => {
      if (request.url.pathname === '/v1/me/library/playlist-folders') {
        return request.method === 'POST'
          ? Response.json({ data: [{ id: 'p.created' }] }, { status: 201 })
          : Response.json({ data: [] });
      }
      return Response.json({ data: [{ id: 'p.new' }] }, { status: 201 });
    });

    const saved = await buildSaveReport(apple.session, PLAYLIST);

    expect(saved).toMatchObject({ playlistId: 'p.new', isFolderCreated: true });
    const posts = apple.requests.filter(isPost);
    expect(posts[0]?.body).toEqual({ attributes: { name: 'mezcla' } });
    expect((posts[1]?.body as { relationships: unknown }).relationships).toMatchObject({
      parent: { data: [{ id: 'p.created', type: 'library-playlist-folders' }] },
    });
  });

  it('does not follow a next page that leaves the library', async () => {
    const apple = makeAppleStub((request) =>
      request.method === 'POST'
        ? Response.json({ data: [{ id: 'p.x' }] }, { status: 201 })
        : Response.json({ data: [], next: 'https://example.com/v1/me/library/more' }),
    );

    await buildSaveReport(apple.session, PLAYLIST);

    expect(apple.requests.filter((request) => request.method === 'GET')).toHaveLength(1);
  });

  it('creates the folder for a library that answers 404 to the list of folders', async () => {
    const apple = makeAppleStub((request) =>
      request.method === 'POST'
        ? Response.json({ data: [{ id: 'p.made' }] }, { status: 201 })
        : undefined,
    );

    const saved = await buildSaveReport(apple.session, PLAYLIST);

    expect(saved.isFolderCreated).toBe(true);
    expect(apple.requests.filter(isPost)[0]?.body).toEqual({ attributes: { name: 'mezcla' } });
  });

  it('waits and asks again when the list of folders comes too fast after a search', async () => {
    let listings = 0;
    const apple = makeAppleStub((request) => {
      if (request.method === 'POST') {
        return Response.json({ data: [{ id: 'p.new' }] }, { status: 201 });
      }
      listings += 1;
      return listings === 1
        ? new Response(null, { status: 429 })
        : Response.json({ data: [{ id: 'p.mezcla', attributes: { name: 'mezcla' } }] });
    });

    expect(await buildSaveReport(apple.session, PLAYLIST)).toMatchObject({
      playlistId: 'p.new',
      isFolderCreated: false,
    });
  });

  it('saves nothing and says why when Apple refuses or cannot list the folders', async () => {
    const signedOut = makeAppleStub(() => new Response(null, { status: 403 }));
    await expect(buildSaveReport(signedOut.session, PLAYLIST)).rejects.toThrow(
      'Run connect.mjs to sign in again',
    );
    expect(signedOut.requests.filter(isPost)).toHaveLength(0);

    const broken = makeAppleStub(() => new Response('oops', { status: 500 }));
    await expect(buildSaveReport(broken.session, PLAYLIST)).rejects.toThrow(
      'Apple Music answered 500 to GET /v1/me/library/playlist-folders',
    );
    expect(broken.requests.filter(isPost)).toHaveLength(0);
  });

  it('passes on what Apple says is wrong with a playlist, and holds no token', async () => {
    const failing = makeAppleStub((request) =>
      request.method === 'POST'
        ? Response.json({ errors: [{ title: 'Bad Request', detail: 'no' }] }, { status: 400 })
        : Response.json({ data: [{ id: 'p.mezcla', attributes: { name: 'mezcla' } }] }),
    );

    const failure = await buildSaveReport(failing.session, PLAYLIST).catch((error: Error) => error);

    expect((failure as Error).message).toContain('Apple Music answered 400');
    expect((failure as Error).message).toContain('Bad Request / no');
    expect((failure as Error).message).not.toContain('token-stub');
  });

  it('says the playlist may exist when the answer to the save is lost', async () => {
    const apple = makeAppleStub((request) => {
      if (request.method === 'POST') {
        throw new Error('socket hang up');
      }
      return Response.json({ data: [{ id: 'p.mezcla', attributes: { name: 'mezcla' } }] });
    });

    await expect(buildSaveReport(apple.session, PLAYLIST)).rejects.toThrow(
      'It may have been done all the same: look in the Music app before trying again.',
    );
  });
});

describe('the report of a save', () => {
  it('reports what was sent and where', async () => {
    const apple = makeAppleStub((request) =>
      request.method === 'POST'
        ? Response.json({ data: [{ id: 'p.new' }] }, { status: 201 })
        : Response.json({ data: [{ id: 'p.mezcla', attributes: { name: 'mezcla' } }] }),
    );

    expect(await buildSaveReport(apple.session, PLAYLIST)).toEqual({
      name: 'Sunday',
      trackCount: 2,
      folder: 'mezcla',
      playlistId: 'p.new',
      isFolderCreated: false,
    });
  });
});

// ---- Helpers ----

const PLAYLIST = { name: 'Sunday', description: 'Slow ones', trackIds: ['111', '222'] };

function isPost(request: AppleRequest): boolean {
  return request.method === 'POST';
}
