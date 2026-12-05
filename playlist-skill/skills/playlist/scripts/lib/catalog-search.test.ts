import { describe, expect, it } from 'vitest';

import { type AppleRequest, makeAppleStub } from './apple-stub.ts';
import { buildSearchReport, readSongs, searchSongs } from './catalog-search.mjs';

describe('readSongs', () => {
  it('reads a list of titles and artists', () => {
    expect(readSongs('[{ "title": " Hyperballad ", "artist": "Björk", "year": 1995 }]')).toEqual([
      { title: 'Hyperballad', artist: 'Björk' },
    ]);
  });

  it('says what is wrong with anything else', () => {
    expect(() => readSongs('not json')).toThrow('not valid JSON');
    expect(() => readSongs('[]')).toThrow('1 to 100 songs');
    expect(() => readSongs('{"title":"a","artist":"b"}')).toThrow('1 to 100 songs');
    expect(() => readSongs('[{"title":"a","artist":"b"},{"title":"a"}]')).toThrow('Song 2 needs');
    expect(() => readSongs(JSON.stringify([{ title: 'a'.repeat(201), artist: 'b' }]))).toThrow(
      'Song 1 needs',
    );
  });
});

describe('searchSongs', () => {
  it('matches each song in order, with both tokens sent to Apple only', async () => {
    const apple = makeAppleStub(answerCatalog);
    const songs = Array.from({ length: 12 }, (_, index) => ({
      title: `Song ${index}`,
      artist: 'Artist',
    }));

    const results = await searchSongs(apple.session, 'pe', songs);

    expect(results.map((result) => result.match?.title)).toEqual(songs.map((song) => song.title));
    expect(results[3]).toEqual({
      title: 'Song 3',
      artist: 'Artist',
      match: {
        id: 'id-Song 3 Artist',
        title: 'Song 3',
        artist: 'Artist',
        album: 'Album',
        releaseDate: '2001-01-01',
        previewUrl: null,
        songUrl: null,
        artworkUrl: null,
      },
      isTitleMatch: true,
      isArtistMatch: true,
      alternatives: [],
    });
    expect(apple.requests).toHaveLength(12);
    expect(apple.requests[0]?.url.pathname).toBe('/v1/catalog/pe/search');
    expect(apple.requests[0]?.url.searchParams.get('types')).toBe('songs');
    for (const request of apple.requests) {
      expect(request.url.origin).toBe('https://api.music.apple.com');
      expect(request.developerToken).toBe('Bearer developer.token.stub');
      expect(request.userToken).toBe('user-token-stub');
    }
    expect(JSON.stringify(results)).not.toContain('token');
  });

  it('prefers the result with the title and the artist asked for', async () => {
    const apple = makeAppleStub((request) => {
      const term = request.url.searchParams.get('term');
      if (term === 'Halo Beyonce') {
        return answerSongs([
          ['1', 'Halo', 'Some Cover Band'],
          ['2', 'Halo (Live)', 'Beyoncé'],
          ['3', 'Halo', 'Beyoncé'],
        ]);
      }
      return answerSongs([['9', 'Under Pressure', 'Karaoke Stars']]);
    });

    const results = await searchSongs(apple.session, 'us', [
      { title: 'Halo', artist: 'Beyonce' },
      { title: 'Under Pressure', artist: 'Queen' },
    ]);

    expect(results[0]?.match?.id).toBe('3');
    expect(results[0]).toMatchObject({ isTitleMatch: true, isArtistMatch: true });
    expect(results[0]?.alternatives.map((song) => song.id)).toEqual(['1', '2']);
    expect(results[1]?.match?.id).toBe('9');
    expect(results[1]).toMatchObject({ isTitleMatch: true, isArtistMatch: false });
  });

  it('flags another song by the same artist: the title is compared', async () => {
    const apple = makeAppleStub((request) =>
      request.url.searchParams.get('term') === 'Blue Joni Mitchell'
        ? answerSongs([
            ['1', 'A Case of You', 'Joni Mitchell'],
            ['2', 'Blue', 'Joni Mitchell'],
          ])
        : answerSongs([
            ['3', 'Army of Me', 'Björk'],
            ['4', 'Jóga', 'Björk'],
          ]),
    );

    const results = await searchSongs(apple.session, 'us', [
      { title: 'Blue', artist: 'Joni Mitchell' },
      { title: 'Hyperballad', artist: 'Björk' },
    ]);

    expect(results[0]?.match?.id).toBe('2');
    expect(results[0]).toMatchObject({ isTitleMatch: true, isArtistMatch: true });
    expect(results[1]?.match?.id).toBe('3');
    expect(results[1]).toMatchObject({ isTitleMatch: false, isArtistMatch: true });
  });

  it.each([
    // asked title, the catalog's title, whether it is the song asked for
    ['Halo', 'Halo (Live)', true],
    ['Hey Jude', 'Hey Jude - Remastered 2015', true],
    ['Billie Jean', 'Billie Jean (Single Version)', true],
    ['Satisfaction', "(I Can't Get No) Satisfaction", true],
    ['Revolution 9', 'Revolution', false],
    ['One', 'One Tree Hill', false],
    ['Love', 'Love Me Do', false],
  ])(
    'compares titles by name, a version note aside: %s against %s',
    async (title, name, isSameSong) => {
      const apple = makeAppleStub(() => answerSongs([['1', name, 'Artist']]));

      const [result] = await searchSongs(apple.session, 'us', [{ title, artist: 'Artist' }]);

      expect(result?.isTitleMatch).toBe(isSameSong);
      expect(result?.isArtistMatch).toBe(true);
    },
  );

  it.each([
    // asked artist, catalog artists in the catalog's order, the id expected, whether by the artist
    ['Queen', ['Queens of the Stone Age'], '0', false],
    ['Air', ['Air Supply', 'Air'], '1', true],
    ['The Beatles', ['The Beatles Tribute Band', 'The Beatles'], '1', true],
    ['Rush', ['Crush'], '0', false],
    ['Queen', ['Queen & David Bowie'], '0', true],
    ['David Bowie & Queen', ['Queen & David Bowie'], '0', true],
    ['Simon and Garfunkel', ['Simon & Garfunkel'], '0', true],
    ['Florence and the Machine', ['Florence + the Machine'], '0', true],
    ['Beatles', ['The Beatles'], '0', true],
    ['Rihanna', ['Calvin Harris feat. Rihanna'], '0', true],
    ['AC/DC', ['AC/DC'], '0', true],
    ['!!!', ['!!!'], '0', true],
    ['坂本龍一', ['坂本龍一'], '0', true],
    ['Hers', ['Feathers'], '0', false],
    ['The Wailers', ['Bob Marley & The Wailers'], '0', false],
    ['Bob Marley and the Wailers', ['Bob Marley & The Wailers'], '0', true],
    ['Earth Wind and Fire', ['Earth, Wind & Fire'], '0', true],
    ['Japan', ['X Japan'], '0', false],
  ])('compares artists by whole names: %s against %j', async (artist, catalogArtists, id, isBy) => {
    const apple = makeAppleStub(() =>
      answerSongs(catalogArtists.map((name, index) => [String(index), 'Song', name])),
    );

    const [result] = await searchSongs(apple.session, 'us', [{ title: 'Song', artist }]);

    expect(result?.match?.id).toBe(id);
    expect(result?.isArtistMatch).toBe(isBy);
  });

  it('reports a song the catalog does not have as not matched', async () => {
    const apple = makeAppleStub(() => Response.json({ results: {} }));

    const results = await searchSongs(apple.session, 'us', [
      { title: 'Nothing', artist: 'Nobody' },
    ]);

    expect(results).toEqual([
      {
        title: 'Nothing',
        artist: 'Nobody',
        match: null,
        isTitleMatch: false,
        isArtistMatch: false,
        alternatives: [],
      },
    ]);
  });

  it('asks again when Apple says the requests come too fast', async () => {
    let attempts = 0;
    const apple = makeAppleStub(() => {
      attempts += 1;
      return attempts < 3
        ? new Response(null, { status: 429 })
        : answerSongs([['1', 'Song', 'Artist']]);
    });

    const results = await searchSongs(apple.session, 'us', [{ title: 'Song', artist: 'Artist' }]);

    expect(results[0]?.match?.id).toBe('1');
    expect(attempts).toBe(3);
  });

  it('keeps going when one song fails, and says why', async () => {
    const apple = makeAppleStub((request) =>
      request.url.searchParams.get('term') === 'Broken Artist'
        ? Response.json({ errors: [{ title: 'Server Error' }] }, { status: 500 })
        : answerCatalog(request),
    );

    const results = await searchSongs(apple.session, 'us', [
      { title: 'Broken', artist: 'Artist' },
      { title: 'Fine', artist: 'Artist' },
    ]);

    expect(results[0]?.match).toBeNull();
    expect(results[0]?.problem).toContain('Apple Music answered 500');
    expect(results[0]?.problem).toContain('Server Error');
    expect(results[1]?.match?.title).toBe('Fine');
  });

  it('gives up on a song Apple keeps refusing as too fast, after four tries', async () => {
    const apple = makeAppleStub(() => new Response(null, { status: 429 }));

    const [result] = await searchSongs(apple.session, 'us', [{ title: 'Song', artist: 'Artist' }]);

    expect(apple.requests).toHaveLength(4);
    expect(result?.problem).toContain('Apple Music answered 429');
  });

  it('stops when Apple refuses the sign-in or the key, and says what to do', async () => {
    const signedOut = makeAppleStub(() => new Response(null, { status: 403 }));
    const keyRefused = makeAppleStub(() => new Response(null, { status: 401 }));
    const songs = [{ title: 'Song', artist: 'Artist' }];

    await expect(searchSongs(signedOut.session, 'us', songs)).rejects.toThrow(
      'Run connect.mjs to sign in again',
    );
    await expect(searchSongs(keyRefused.session, 'us', songs)).rejects.toThrow(
      'Apple does not accept the developer token',
    );
  });
});

describe('what a match carries to listen to it', () => {
  it('gives the clip, the page and the cover of a song, the cover as a square of 200', async () => {
    const apple = makeAppleStub(() =>
      answerAttributes({
        previews: [{ url: 'https://audio-ssl.itunes.apple.com/itunes-assets/a/clip.m4a' }],
        url: 'https://music.apple.com/pe/album/halo/1?i=2',
        artwork: { url: 'https://is1-ssl.mzstatic.com/image/thumb/a/cover.jpg/{w}x{h}bb.{f}' },
      }),
    );

    const [result] = await searchSongs(apple.session, 'pe', [{ title: 'Halo', artist: 'Beyoncé' }]);

    expect(result?.match).toMatchObject({
      previewUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/a/clip.m4a',
      songUrl: 'https://music.apple.com/pe/album/halo/1?i=2',
      artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/a/cover.jpg/200x200bb.jpg',
    });
  });

  it('gives null for each one Apple does not give', async () => {
    const apple = makeAppleStub(() => answerAttributes({ previews: [], artwork: {} }));

    const [result] = await searchSongs(apple.session, 'pe', [{ title: 'Halo', artist: 'Beyoncé' }]);

    expect(result?.match).toMatchObject({ previewUrl: null, songUrl: null, artworkUrl: null });
  });

  it('gives null for an address that is not https on the hosts of its kind', async () => {
    const apple = makeAppleStub(() =>
      answerAttributes({
        previews: [{ url: 'http://audio-ssl.itunes.apple.com/clip.m4a' }],
        url: 'https://music.apple.com.example.org/song',
        artwork: { url: 'javascript:alert(1)//{w}x{h}' },
      }),
    );
    const otherKinds = makeAppleStub(() =>
      answerAttributes({
        previews: [{ url: 'https://music.apple.com/clip.m4a' }],
        url: 'https://is1-ssl.mzstatic.com/song',
        artwork: { url: 'https://audio-ssl.itunes.apple.com/{w}x{h}.jpg' },
      }),
    );

    const [result] = await searchSongs(apple.session, 'pe', [{ title: 'Halo', artist: 'Beyoncé' }]);

    const [otherResult] = await searchSongs(otherKinds.session, 'pe', [
      { title: 'Halo', artist: 'Beyoncé' },
    ]);

    expect(result?.match).toMatchObject({ previewUrl: null, songUrl: null, artworkUrl: null });
    expect(otherResult?.match).toMatchObject({ previewUrl: null, songUrl: null, artworkUrl: null });
  });
});

describe('buildSearchReport', () => {
  it('reports the storefront and the counts, with alternatives only for a match in doubt', async () => {
    const apple = makeAppleStub((request) => {
      if (request.url.pathname === '/v1/me/storefront') {
        return Response.json({ data: [{ id: 'pe' }] });
      }
      const term = request.url.searchParams.get('term');
      if (term === 'Missing Nobody') {
        return Response.json({ results: {} });
      }
      return answerSongs([
        ['1', 'Halo', term === 'Halo Beyoncé' ? 'Beyoncé' : 'Cover Band'],
        ['2', 'Halo (Live)', 'Beyoncé'],
      ]);
    });
    const songs = [
      { title: 'Halo', artist: 'Beyoncé' },
      { title: 'Halo', artist: 'Somebody Else' },
      { title: 'Missing', artist: 'Nobody' },
    ];

    const report = await buildSearchReport(apple.session, songs, { hasAlternatives: false });
    const fullReport = await buildSearchReport(apple.session, songs, { hasAlternatives: true });

    expect(report).toMatchObject({ storefront: 'pe', songCount: 3, matchedCount: 2 });
    expect(Object.keys(report.results[0] ?? {})).toEqual([
      'title',
      'artist',
      'match',
      'isTitleMatch',
      'isArtistMatch',
    ]);
    expect(report.results[1]).toMatchObject({ isArtistMatch: false });
    expect(report.results[1]).toHaveProperty('alternatives');
    expect(report.results[2]).toMatchObject({ match: null, alternatives: [] });
    expect(fullReport.results[0]).toHaveProperty('alternatives');
    expect(apple.requests[0]?.url.pathname).toBe('/v1/me/storefront');
    expect(apple.requests[1]?.url.pathname).toBe('/v1/catalog/pe/search');
  });
});

// ---- Helpers ----

// Songs as [id, title, artist].
function answerSongs(songs: string[][]): Response {
  const data = songs.map((song) => ({
    id: song[0],
    attributes: { name: song[1], artistName: song[2] },
  }));
  return Response.json({ results: { songs: { data } } });
}

// One song, "Halo" by Beyoncé, with whatever else a test gives it.
function answerAttributes(attributes: Record<string, unknown>): Response {
  const data = [{ id: '1', attributes: { name: 'Halo', artistName: 'Beyoncé', ...attributes } }];
  return Response.json({ results: { songs: { data } } });
}

// A catalog that has every song asked for, by the artist "Artist".
function answerCatalog(request: AppleRequest): Response | undefined {
  const term = request.url.searchParams.get('term');
  if (term === null) {
    return undefined;
  }
  const attributes = {
    name: term.replace(/ Artist$/, ''),
    artistName: 'Artist',
    albumName: 'Album',
    releaseDate: '2001-01-01',
  };
  return Response.json({ results: { songs: { data: [{ id: `id-${term}`, attributes }] } } });
}
