import { describe, expect, it } from 'vitest';

import { fetchStorefront } from './apple-music-api.mjs';
import { type AppleRequest, makeAppleStub } from './apple-stub.ts';
import { readSongs, searchSongs } from './catalog-search.mjs';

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
  it('matches each song in the storefront, in order, with both tokens sent to Apple only', async () => {
    const apple = makeAppleStub(answerCatalog);
    const songs = Array.from({ length: 12 }, (_, index) => ({
      title: `Song ${index}`,
      artist: 'Artist',
    }));

    const storefront = await fetchStorefront(apple.session);
    const results = await searchSongs(apple.session, storefront, songs);

    expect(storefront).toBe('pe');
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
      },
      isArtistMatch: true,
      alternatives: [],
    });
    const searches = apple.requests.filter((request) => request.url.pathname.includes('search'));
    expect(searches).toHaveLength(12);
    expect(searches[0]?.url.pathname).toBe('/v1/catalog/pe/search');
    expect(searches[0]?.url.searchParams.get('types')).toBe('songs');
    for (const request of apple.requests) {
      expect(request.url.origin).toBe('https://api.music.apple.com');
      expect(request.developerToken).toBe('Bearer developer.token.stub');
      expect(request.userToken).toBe('user-token-stub');
    }
    expect(JSON.stringify(results)).not.toContain('token');
  });

  it('prefers the result by the artist asked for, and says when there is none', async () => {
    const apple = makeAppleStub((request) => {
      const term = request.url.searchParams.get('term');
      if (term === 'Halo Beyonce') {
        return answerSongs([
          { id: '1', name: 'Halo', artistName: 'Some Cover Band' },
          { id: '2', name: 'Halo', artistName: 'Beyoncé' },
          { id: '3', name: 'Halo (Live)', artistName: 'Beyoncé' },
        ]);
      }
      return answerSongs([{ id: '9', name: 'Under Pressure', artistName: 'Karaoke Stars' }]);
    });

    const results = await searchSongs(apple.session, 'us', [
      { title: 'Halo', artist: 'Beyonce' },
      { title: 'Under Pressure', artist: 'Queen' },
    ]);

    expect(results[0]?.match?.id).toBe('2');
    expect(results[0]?.isArtistMatch).toBe(true);
    expect(results[0]?.alternatives.map((song) => song.id)).toEqual(['1', '3']);
    expect(results[1]?.match?.id).toBe('9');
    expect(results[1]?.isArtistMatch).toBe(false);
  });

  it('reports a song the catalog does not have as not matched', async () => {
    const apple = makeAppleStub(() => Response.json({ results: {} }));

    const results = await searchSongs(apple.session, 'us', [
      { title: 'Nothing', artist: 'Nobody' },
    ]);

    expect(results).toEqual([
      { title: 'Nothing', artist: 'Nobody', match: null, isArtistMatch: false, alternatives: [] },
    ]);
  });

  it('asks again when Apple says the requests come too fast', async () => {
    let attempts = 0;
    const apple = makeAppleStub(() => {
      attempts += 1;
      return attempts < 3
        ? new Response(null, { status: 429 })
        : answerSongs([{ id: '1', name: 'Song', artistName: 'Artist' }]);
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

  it('stops when Apple refuses the sign-in, and says to connect again', async () => {
    const apple = makeAppleStub(() => new Response(null, { status: 403 }));

    await expect(
      searchSongs(apple.session, 'us', [{ title: 'Song', artist: 'Artist' }]),
    ).rejects.toThrow('Run connect.mjs to sign in again');
  });
});

// ---- Helpers ----

interface StubSong {
  id: string;
  name: string;
  artistName: string;
}

function answerSongs(songs: StubSong[]): Response {
  const data = songs.map((song) => ({
    id: song.id,
    attributes: { name: song.name, artistName: song.artistName },
  }));
  return Response.json({ results: { songs: { data } } });
}

// A catalog that has every song asked for, by the artist "Artist".
function answerCatalog(request: AppleRequest): Response | undefined {
  if (request.url.pathname === '/v1/me/storefront') {
    return Response.json({ data: [{ id: 'pe' }] });
  }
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
