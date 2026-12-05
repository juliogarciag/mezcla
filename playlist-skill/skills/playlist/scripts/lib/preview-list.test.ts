import { describe, expect, it } from 'vitest';

import { buildPageList, countClips, readPreview } from './preview-list.mjs';

describe('readPreview', () => {
  it('reads a name and the songs as search.mjs printed them, keeping what the page shows', () => {
    const preview = readPreview(
      JSON.stringify({
        name: ' Sunday, slowly ',
        songs: [
          {
            title: 'Halo',
            artist: 'Beyoncé',
            match: { ...HALO, releaseDate: '2008-11-14' },
            isTitleMatch: true,
            isArtistMatch: true,
            alternatives: [],
          },
          { title: 'Missing', artist: 'Nobody', match: null, isTitleMatch: false },
          { title: 'Unsearched', artist: 'Somebody' },
        ],
      }),
    );

    expect(preview).toEqual({
      name: 'Sunday, slowly',
      songs: [
        { title: 'Halo', artist: 'Beyoncé', match: HALO },
        { title: 'Missing', artist: 'Nobody', match: null },
        { title: 'Unsearched', artist: 'Somebody', match: null },
      ],
    });
  });

  it('drops an address that is not https on one of Apple’s hosts, and keeps the song', () => {
    const preview = readPreview(
      JSON.stringify({
        name: 'List',
        songs: [
          {
            title: 'Halo',
            artist: 'Beyoncé',
            match: {
              ...HALO,
              previewUrl: 'https://example.org/clip.m4a',
              songUrl: 'javascript:alert(1)',
              artworkUrl: 'http://is1-ssl.mzstatic.com/cover.jpg',
            },
          },
        ],
      }),
    );

    expect(preview.songs[0]?.match).toEqual({
      ...HALO,
      previewUrl: null,
      songUrl: null,
      artworkUrl: null,
    });
  });

  it('cuts a catalog text that is very long, and takes out what is not to be read', () => {
    const preview = readPreview(
      JSON.stringify({
        name: 'Li\u0000st\u202E',
        songs: [
          {
            title: 'Halo',
            artist: 'Beyoncé',
            match: {
              title: `${'a'.repeat(299)}😀x`,
              artist: 'abc \u202Edcba\u2066 txt\u200F.\u200Bexe',
              album: 'b'.repeat(400),
            },
          },
        ],
      }),
    );

    expect(preview.name).toBe('Li st');
    expect(preview.songs[0]?.match).toMatchObject({
      title: `${'a'.repeat(299)}😀`,
      artist: 'abc  dcba  txt . exe',
      album: 'b'.repeat(300),
    });
  });

  it('says what is wrong with anything else', () => {
    const song = { title: 'Halo', artist: 'Beyoncé', match: null };
    expect(() => readPreview('nope')).toThrow('not valid JSON');
    expect(() => readPreview('null')).toThrow('needs a "name"');
    expect(() => readPreview(JSON.stringify({ songs: [song] }))).toThrow('needs a "name"');
    expect(() => readPreview(JSON.stringify({ name: 'a'.repeat(101), songs: [song] }))).toThrow(
      'needs a "name"',
    );
    expect(() => readPreview(JSON.stringify({ name: 'List', songs: [] }))).toThrow(
      'Give 1 to 300 "songs"',
    );
    expect(() => readPreview(JSON.stringify({ name: 'List', songs: 'Halo' }))).toThrow(
      'Give 1 to 300 "songs"',
    );
    expect(() =>
      readPreview(JSON.stringify({ name: 'List', songs: Array.from({ length: 301 }, () => song) })),
    ).toThrow('Give 1 to 300 "songs"');
    expect(() => readPreview(JSON.stringify({ name: 'List', songs: [song, null] }))).toThrow(
      'Song 2 needs a "title" and an "artist"',
    );
    expect(() =>
      readPreview(JSON.stringify({ name: 'List', songs: [{ ...song, match: 'Halo' }] })),
    ).toThrow('Song 1\'s "match" is null or what search.mjs printed');
    expect(() =>
      readPreview(JSON.stringify({ name: 'List', songs: [{ ...song, match: { title: 'Halo' } }] })),
    ).toThrow('Song 1\'s "match" is null or what search.mjs printed');
    expect(() => readPreview(JSON.stringify({ name: '\u0000 \u202E', songs: [song] }))).toThrow(
      'needs a "name"',
    );
  });
});

describe('readPreview, on what tells one song from another', () => {
  it('keeps an id that is one, and drops anything else', () => {
    const ids = ['1440818839', 'i.AbC123', '../a', 'a b', '', 7, null, 'x'.repeat(65)];
    const preview = readPreview(
      JSON.stringify({
        name: 'List',
        songs: ids.map((id) => ({ title: 'Halo', artist: 'Beyoncé', match: { ...HALO, id } })),
      }),
    );

    expect(preview.songs.map((song) => song.match?.id)).toEqual([
      '1440818839',
      'i.AbC123',
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('reads again what it has read, as it was: the server checks what the script checked', () => {
    const preview = readPreview(JSON.stringify(PREVIEW));

    expect(readPreview(JSON.stringify(preview))).toEqual(preview);
  });
});

describe('buildPageList', () => {
  it('gives one card a song in order: a match with its cover, clip and link, and the ones without', () => {
    const list = buildPageList(PREVIEW);

    expect(list.name).toBe('Sunday, slowly');
    expect(list.summary).toBe('3 songs · 1 with a clip of about 30 seconds');
    expect(list.songs).toEqual([
      {
        key: '1440818839 #1',
        isMissing: false,
        title: 'Halo',
        credit: 'Beyoncé · I Am... Sasha Fierce',
        asked: 'Asked for: Halo by Beyonce',
        clipUrl: HALO.previewUrl,
        songUrl: HALO.songUrl,
        coverUrl: HALO.artworkUrl,
      },
      {
        key: 'unnamed Hyperballad Björk #1',
        isMissing: false,
        title: 'Hyperballad',
        credit: 'Björk',
        asked: 'Asked for: Hyperballad by Bjork',
        clipUrl: null,
        songUrl: null,
        coverUrl: null,
      },
      {
        key: 'missing Missing Nobody #1',
        isMissing: true,
        title: 'Missing',
        credit: 'Nobody',
        asked: null,
        clipUrl: null,
        songUrl: null,
        coverUrl: null,
      },
    ]);
  });

  it('says what was asked for only under a match spelled another way, case and width aside', () => {
    const list = buildPageList({
      name: 'List',
      songs: [
        { title: 'halo', artist: 'ＢＥＹＯＮＣÉ', match: HALO },
        { title: 'Halo', artist: 'Beyoncé', match: { ...HALO, title: 'Halo (Live)' } },
        { title: 'Halo', artist: 'Beyoncé', match: { ...HALO, artist: 'Cover Band' } },
      ],
    });

    expect(list.songs.map((song) => song.asked)).toEqual([
      null,
      'Asked for: Halo by Beyoncé',
      'Asked for: Halo by Beyoncé',
    ]);
  });

  it('gives a song the same key after a revision, and two of the same song a key each', () => {
    const other = { ...HALO, id: '2', title: 'Hyperballad' };
    const first = buildPageList({
      name: 'List',
      songs: [
        { title: 'Halo', artist: 'Beyoncé', match: HALO },
        { title: 'Hyperballad', artist: 'Björk', match: other },
        { title: 'Halo', artist: 'Beyoncé', match: HALO },
        { title: 'Gone', artist: 'Nobody', match: null },
        { title: 'Gone', artist: 'Nobody', match: null },
      ],
    });
    const revised = buildPageList({
      name: 'List, revised',
      songs: [
        { title: 'Hyperballad', artist: 'Bjork', match: other },
        { title: 'New', artist: 'Somebody', match: { ...HALO, id: '3' } },
        { title: 'Halo', artist: 'Beyoncé', match: HALO },
      ],
    });

    expect(first.songs.map((song) => song.key)).toEqual([
      '1440818839 #1',
      '2 #1',
      '1440818839 #2',
      'missing Gone Nobody #1',
      'missing Gone Nobody #2',
    ]);
    expect(revised.songs.map((song) => song.key)).toEqual(['2 #1', '3 #1', '1440818839 #1']);
    expect(new Set(first.songs.map((song) => song.key)).size).toBe(5);
  });

  it('never carries an address that is not Apple’s, given as search.mjs would print it', () => {
    const preview = readPreview(
      JSON.stringify({
        name: 'List',
        songs: [
          {
            title: 'Halo',
            artist: 'Beyoncé',
            match: {
              ...HALO,
              previewUrl: 'https://evil.example/clip.m4a',
              songUrl: 'javascript:alert(document.domain)',
              artworkUrl: 'https://music.apple.com.evil.example/"onerror="alert(1)',
            },
          },
          {
            title: 'Hyperballad',
            artist: 'Björk',
            match: {
              ...HALO,
              previewUrl: 'http://audio-ssl.itunes.apple.com/clip.m4a',
              songUrl: 'https://music.apple.com@evil.example/',
              artworkUrl: 'data:image/svg+xml,<svg onload=alert(1)>',
            },
          },
          {
            title: 'Other Hosts',
            artist: 'Apple',
            match: {
              ...HALO,
              previewUrl: 'https://appleid.apple.com/clip.m4a',
              songUrl: 'https://idmsa.apple.com/song',
              artworkUrl: 'https://music.apple.com/cover.jpg',
            },
          },
        ],
      }),
    );

    const list = buildPageList(preview);

    const sent = JSON.stringify(list);
    expect(sent).not.toContain('evil.example');
    expect(sent).not.toContain('appleid.apple.com');
    expect(sent).not.toContain('idmsa.apple.com');
    expect(sent).not.toContain('javascript:');
    expect(sent).not.toContain('data:');
    expect(sent).not.toContain('http');
    expect(list.songs).toHaveLength(3);
    for (const song of list.songs) {
      expect([song.clipUrl, song.songUrl, song.coverUrl]).toEqual([null, null, null]);
    }
  });

  it('is the same list for the same songs: nothing of the moment or the machine is in it', () => {
    expect(buildPageList(PREVIEW)).toEqual(buildPageList(PREVIEW));
    expect(JSON.stringify(buildPageList(PREVIEW))).not.toMatch(
      /token|team ?id|key ?id|bearer|authorization/i,
    );
  });
});

describe('countClips', () => {
  it('counts the songs that have a clip', () => {
    expect(countClips(PREVIEW)).toBe(1);
  });
});

// ---- Helpers ----

const HALO = {
  id: '1440818839',
  title: 'Halo',
  artist: 'Beyoncé',
  album: 'I Am... Sasha Fierce',
  previewUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview1/v4/halo.m4a',
  songUrl: 'https://music.apple.com/pe/album/halo/1?i=2',
  artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/Music1/v4/halo.jpg/200x200bb.jpg',
};

// A match with everything, a match with no clip, no cover, no page and no album, and a miss.
const PREVIEW = {
  name: 'Sunday, slowly',
  songs: [
    { title: 'Halo', artist: 'Beyonce', match: HALO },
    {
      title: 'Hyperballad',
      artist: 'Bjork',
      match: {
        id: null,
        title: 'Hyperballad',
        artist: 'Björk',
        album: null,
        previewUrl: null,
        songUrl: null,
        artworkUrl: null,
      },
    },
    { title: 'Missing', artist: 'Nobody', match: null },
  ],
};
