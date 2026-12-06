import { describe, expect, it } from 'vitest';

import { type AppleRequest, makeAppleStub } from './apple-stub.ts';
import { buildAddReport, buildSaveReport, readAddition, readPlaylist } from './library.mjs';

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

describe('readAddition', () => {
  it('reads a playlist by its id or by its name, and each catalog id once', () => {
    expect(
      readAddition('{ "playlistId": "p.Abc-1_2", "trackIds": ["111", "222", "111"] }'),
    ).toEqual({ playlistId: 'p.Abc-1_2', name: null, trackIds: ['111', '222'] });
    expect(readAddition('{ "name": " Sunday ", "trackIds": ["111"] }')).toEqual({
      playlistId: null,
      name: 'Sunday',
      trackIds: ['111'],
    });
  });

  it('says what is wrong with anything else', () => {
    expect(() => readAddition('not json')).toThrow('not valid JSON');
    expect(() => readAddition('null')).toThrow('Say which playlist');
    expect(() => readAddition('{ "trackIds": ["1"] }')).toThrow('Say which playlist');
    expect(() => readAddition('{ "playlistId": "p.a", "name": "a", "trackIds": ["1"] }')).toThrow(
      'not both',
    );
    for (const playlistId of ['p.a/../../x', 'p.', '../p.a', 'a.123', 'p.a?x=1', 12]) {
      const input = JSON.stringify({ playlistId, trackIds: ['1'] });
      expect(() => readAddition(input)).toThrow("is not a playlist's id");
    }
    expect(() => readAddition('{ "name": " ", "trackIds": ["1"] }')).toThrow('"name" is');
    expect(() => readAddition('{ "name": "a", "trackIds": [] }')).toThrow('"trackIds" is a list');
    expect(() => readAddition('{ "name": "a", "trackIds": ["1", "../me"] }')).toThrow(
      'Track 2 is not a catalog id',
    );
  });
});

describe('buildAddReport', () => {
  it('adds to the end of a playlist of the mezcla folder, through Apple only', async () => {
    const apple = makeLibraryStub({});

    const report = await buildAddReport(apple.session, ADDITION);

    expect(report).toEqual({
      playlistId: 'p.sunday',
      name: 'Sunday',
      folder: 'mezcla',
      position: 'end',
      addedCount: 2,
      addedTrackIds: ['333', '444'],
      skippedTrackIds: [],
    });
    const posts = apple.requests.filter(isPost);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.url.pathname).toBe('/v1/me/library/playlists/p.sunday/tracks');
    expect(posts[0]?.body).toEqual({
      data: [
        { id: '333', type: 'songs' },
        { id: '444', type: 'songs' },
      ],
    });
    // The folder, its playlists and the playlist's songs are read before anything is written.
    expect(apple.requests.map((request) => `${request.method} ${request.url.pathname}`)).toEqual([
      'GET /v1/me/library/playlist-folders',
      'GET /v1/me/library/playlist-folders/p.mezcla/children',
      'GET /v1/me/library/playlists/p.sunday/tracks',
      'POST /v1/me/library/playlists/p.sunday/tracks',
    ]);
    for (const request of apple.requests) {
      expect(request.url.origin).toBe('https://api.music.apple.com');
      expect(request.userToken).toBe('user-token-stub');
      expect(request.redirect).toBe('error');
    }
  });

  it('finds the playlist by its name, whatever its capitals', async () => {
    const apple = makeLibraryStub({});

    const report = await buildAddReport(apple.session, {
      playlistId: null,
      name: 'sunday',
      trackIds: ['333'],
    });

    expect(report).toMatchObject({
      playlistId: 'p.sunday',
      name: 'Sunday',
      addedTrackIds: ['333'],
    });
  });

  it('leaves out and names a song the playlist already holds, also one on a later page', async () => {
    const apple = makeLibraryStub({
      answerTracks: (request) =>
        request.url.searchParams.get('offset') === '100'
          ? Response.json({ data: [makeTrack('i.two', '444')] })
          : Response.json({
              data: [makeTrack('i.one', '111')],
              next: '/v1/me/library/playlists/p.sunday/tracks?offset=100',
            }),
    });

    const report = await buildAddReport(apple.session, {
      ...ADDITION,
      trackIds: ['333', '444', '111', 'i.one'],
    });

    expect(report).toMatchObject({
      addedCount: 1,
      addedTrackIds: ['333'],
      skippedTrackIds: ['444', '111', 'i.one'],
    });
    expect(apple.requests.filter(isPost)[0]?.body).toEqual({
      data: [{ id: '333', type: 'songs' }],
    });
    const trackPages = apple.requests.filter(
      (request) => request.method === 'GET' && request.url.pathname.endsWith('/tracks'),
    );
    expect(trackPages.map((request) => request.url.search)).toEqual([
      '?limit=100',
      '?offset=100&limit=100',
    ]);
  });

  it('writes nothing when the playlist holds every song already', async () => {
    const apple = makeLibraryStub({
      answerTracks: () =>
        Response.json({ data: [makeTrack('i.a', '333'), makeTrack('i.b', '444')] }),
    });

    const report = await buildAddReport(apple.session, ADDITION);

    expect(report).toMatchObject({
      addedCount: 0,
      addedTrackIds: [],
      skippedTrackIds: ['333', '444'],
    });
    expect(apple.requests.filter(isPost)).toHaveLength(0);
  });

  it('takes a playlist with no songs, which Apple answers 404 for', async () => {
    const apple = makeLibraryStub({ answerTracks: () => undefined });

    expect(await buildAddReport(apple.session, ADDITION)).toMatchObject({ addedCount: 2 });
  });

  it('refuses a playlist that is not in the mezcla folder, and writes nothing', async () => {
    const apple = makeLibraryStub({});

    const outside = { ...ADDITION, playlistId: 'p.byhand' };
    await expect(buildAddReport(apple.session, outside)).rejects.toThrow(
      'That playlist is not in the mezcla folder of your library, and songs are added to no other. A playlist saved a moment ago can take a minute to show up there. It holds: "Sunday", "Twice", "Twice".',
    );
    // A folder inside the folder is not a playlist, whatever its id.
    const subfolder = { ...ADDITION, playlistId: 'p.subfolder' };
    await expect(buildAddReport(apple.session, subfolder)).rejects.toThrow('is not in the mezcla');
    const unknown = { playlistId: null, name: 'Monday', trackIds: ['333'] };
    await expect(buildAddReport(apple.session, unknown)).rejects.toThrow(
      'No playlist of that name is in the mezcla folder',
    );
    const shared = { playlistId: null, name: 'Twice', trackIds: ['333'] };
    await expect(buildAddReport(apple.session, shared)).rejects.toThrow(
      '2 playlists of that name are in the mezcla folder (p.twice1, p.twice2)',
    );
    expect(apple.requests.filter(isPost)).toHaveLength(0);
    // None of them got as far as reading a playlist's songs.
    expect(apple.requests.some((request) => request.url.pathname.endsWith('/tracks'))).toBe(false);
  });

  it('refuses when the library has no mezcla folder, and creates none', async () => {
    const apple = makeAppleStub(() => Response.json({ data: [] }));

    await expect(buildAddReport(apple.session, ADDITION)).rejects.toThrow(
      'Your library has no mezcla folder',
    );
    expect(apple.requests.filter(isPost)).toHaveLength(0);
  });

  it('adds nothing to a playlist too long to read whole', async () => {
    const apple = makeLibraryStub({
      answerTracks: () =>
        Response.json({
          data: [makeTrack('i.one', '111')],
          next: '/v1/me/library/playlists/p.sunday/tracks?offset=100',
        }),
    });

    await expect(buildAddReport(apple.session, ADDITION)).rejects.toThrow(
      'Nothing was added: the playlist is too long to read whole',
    );
    expect(apple.requests.filter(isPost)).toHaveLength(0);
  });

  it('does not follow a next page that is not the same list', async () => {
    const apple = makeLibraryStub({
      answerTracks: () =>
        Response.json({ data: [], next: '/v1/me/library/playlists/p.other/tracks?offset=100' }),
    });

    await buildAddReport(apple.session, ADDITION);

    expect(
      apple.requests.filter((request) => request.url.pathname.endsWith('/tracks')),
    ).toHaveLength(2);
  });

  it('adds nothing and says why when Apple refuses or cannot be read', async () => {
    const signedOut = makeAppleStub(() => new Response(null, { status: 403 }));
    await expect(buildAddReport(signedOut.session, ADDITION)).rejects.toThrow(
      'Run connect.mjs to sign in again',
    );
    const broken = makeLibraryStub({ answerTracks: () => new Response('oops', { status: 500 }) });
    await expect(buildAddReport(broken.session, ADDITION)).rejects.toThrow(
      'Apple Music answered 500 to GET /v1/me/library/playlists/p.sunday/tracks',
    );
    expect(broken.requests.filter(isPost)).toHaveLength(0);
  });

  it('passes on what Apple says is wrong with an add, and holds no token', async () => {
    const failing = makeLibraryStub({
      answerAdd: () =>
        Response.json({ errors: [{ title: 'Bad Request', detail: 'no' }] }, { status: 400 }),
    });

    const failure = await buildAddReport(failing.session, ADDITION).catch((error: Error) => error);

    expect((failure as Error).message).toContain('Apple Music answered 400');
    expect((failure as Error).message).toContain('Bad Request / no');
    expect((failure as Error).message).not.toContain('token-stub');
  });

  it('says the songs may be there when the answer to the add is lost', async () => {
    const apple = makeLibraryStub({
      answerAdd: () => {
        throw new Error('socket hang up');
      },
    });

    await expect(buildAddReport(apple.session, ADDITION)).rejects.toThrow(
      'It may have been done all the same: look in the Music app before trying again.',
    );
  });
});

// ---- Helpers ----

const PLAYLIST = { name: 'Sunday', description: 'Slow ones', trackIds: ['111', '222'] };

const ADDITION = { playlistId: 'p.sunday', name: null, trackIds: ['333', '444'] };

// A song of a library playlist as Apple lists it: its id in the library, and the catalog's.
function makeTrack(libraryId: string, catalogId: string): unknown {
  return {
    id: libraryId,
    type: 'library-songs',
    attributes: { playParams: { id: libraryId, kind: 'song', isLibrary: true, catalogId } },
  };
}

// A library with a mezcla folder that holds a playlist, two of one name and a folder. The
// playlist holds one song unless a test answers for its tracks, and Apple takes an add with 204.
function makeLibraryStub(answers: {
  answerTracks?: (request: AppleRequest) => Response | undefined;
  answerAdd?: (request: AppleRequest) => Response;
}): ReturnType<typeof makeAppleStub> {
  return makeAppleStub((request) => {
    const path = request.url.pathname;
    if (path === '/v1/me/library/playlist-folders') {
      return Response.json({ data: [{ id: 'p.mezcla', attributes: { name: 'mezcla' } }] });
    }
    if (path === '/v1/me/library/playlist-folders/p.mezcla/children') {
      return Response.json({
        data: [
          { id: 'p.sunday', type: 'library-playlists', attributes: { name: 'Sunday' } },
          { id: 'p.subfolder', type: 'library-playlist-folders', attributes: { name: 'Old' } },
          { id: 'p.twice1', type: 'library-playlists', attributes: { name: 'Twice' } },
          { id: 'p.twice2', type: 'library-playlists', attributes: { name: 'Twice' } },
        ],
      });
    }
    if (path !== '/v1/me/library/playlists/p.sunday/tracks') {
      return undefined;
    }
    if (request.method === 'POST') {
      return answers.answerAdd?.(request) ?? new Response(null, { status: 204 });
    }
    if (answers.answerTracks !== undefined) {
      return answers.answerTracks(request);
    }
    return Response.json({ data: [makeTrack('i.held', '111')] });
  });
}

function isPost(request: AppleRequest): boolean {
  return request.method === 'POST';
}
