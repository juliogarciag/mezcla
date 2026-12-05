import { describe, expect, it } from 'vitest';

import {
  buildArrangement,
  buildCurrentList,
  buildPageList,
  countClips,
  hasSwaps,
  readPreview,
  replaceSong,
} from './preview-list.mjs';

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
      mentions: [],
      revision: null,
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

  it('takes out the tag characters and the line and paragraph separators, of a song and of a mention', () => {
    const hidden = `${TAGS}\u2028\u2029`;
    const spoiled = {
      title: `Ha${hidden}lo`,
      artist: `Bey${hidden}oncé`,
      match: {
        id: '1',
        title: `Ha${hidden}lo`,
        artist: `Bey${hidden}oncé`,
        album: `I Am${hidden}Sasha Fierce`,
      },
    };
    const preview = readList({
      name: `Sun${hidden}day`,
      songs: [spoiled, { title: `Halo${TAGS}`, artist: 'Beyoncé\u2028', match: null }],
      mentions: [
        { ...spoiled, match: { ...spoiled.match, id: '2' } },
        { title: `\u2029Halo${TAGS}`, artist: 'Beyoncé', match: { ...spoiled.match, id: '3' } },
      ],
    });

    const cleaned = {
      title: 'Ha    lo',
      artist: 'Bey    oncé',
      match: { title: 'Ha    lo', artist: 'Bey    oncé', album: 'I Am    Sasha Fierce' },
    };
    expect(preview.name).toBe('Sun    day');
    expect(preview.songs[0]).toMatchObject(cleaned);
    expect(preview.songs[1]).toMatchObject({ title: 'Halo', artist: 'Beyoncé' });
    expect(preview.mentions[0]).toMatchObject(cleaned);
    expect(preview.mentions[1]).toMatchObject({ title: 'Halo', artist: 'Beyoncé' });
    expect(JSON.stringify(preview)).not.toMatch(/[\u2028\u2029\u{E0000}-\u{E007F}]/u);
    const pageList = buildPageList(buildArrangement(preview), 1);
    expect(JSON.stringify(pageList)).not.toMatch(/[\u2028\u2029\u{E0000}-\u{E007F}]/u);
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

  it('reads again a list with mentions and a revision, as it was', () => {
    const preview = readList({ ...SWAPPABLE, revision: 4 });

    expect(preview.mentions).toHaveLength(3);
    expect(preview.revision).toBe(4);
    expect(readPreview(JSON.stringify(preview))).toEqual(preview);
  });
});

describe('readPreview, on the honorable mentions', () => {
  it('reads the mentions as it reads the songs, keeping what the page shows', () => {
    const preview = readList({
      ...PREVIEW,
      mentions: [
        {
          title: ' Jóga ',
          artist: 'Björk',
          match: { ...JOGA, releaseDate: '1997-09-22' },
          isTitleMatch: true,
          isArtistMatch: true,
          alternatives: [],
        },
        MENTIONS[1],
        MENTIONS[2],
      ],
    });

    expect(preview.mentions).toEqual(MENTIONS);
    expect(preview.songs).toEqual(readList(PREVIEW).songs);
  });

  it('reads a list without mentions, left out or null, as one with none', () => {
    expect(readList(PREVIEW).mentions).toEqual([]);
    expect(readList({ ...PREVIEW, mentions: null }).mentions).toEqual([]);
  });

  it('cuts a mention’s catalog text that is very long, and takes out what is not to be read', () => {
    const preview = readList({
      name: 'List',
      songs: [{ title: 'Halo', artist: 'Beyoncé', match: HALO }],
      mentions: [
        {
          title: 'Jó\u0000ga\u202E',
          artist: '\u200BBjörk ',
          match: {
            id: '201',
            title: `${'a'.repeat(299)}😀x`,
            artist: 'abc \u202Edcba\u2066 txt\u200F.\u200Bexe',
            album: 'b'.repeat(400),
          },
        },
      ],
    });

    expect(preview.mentions[0]).toMatchObject({
      title: 'Jó ga',
      artist: 'Björk',
      match: {
        id: '201',
        title: `${'a'.repeat(299)}😀`,
        artist: 'abc  dcba  txt . exe',
        album: 'b'.repeat(300),
      },
    });
  });

  it('drops a mention’s address that is not https on one of Apple’s hosts, and keeps the mention', () => {
    const preview = readList({
      name: 'List',
      songs: [{ title: 'Halo', artist: 'Beyoncé', match: HALO }],
      mentions: [
        {
          title: 'Jóga',
          artist: 'Björk',
          match: {
            ...JOGA,
            previewUrl: 'https://example.org/clip.m4a',
            songUrl: 'javascript:alert(1)',
            artworkUrl: 'http://is1-ssl.mzstatic.com/cover.jpg',
          },
        },
      ],
    });

    expect(preview.mentions[0]?.match).toEqual({
      ...JOGA,
      previewUrl: null,
      songUrl: null,
      artworkUrl: null,
    });
  });

  it('refuses mentions that are not as many as the songs, saying how many', () => {
    const wrongCounts = [
      [...MENTIONS, { title: 'Angel', artist: 'Massive Attack', match: { ...JOGA, id: '204' } }],
      MENTIONS.slice(0, 2),
      'Jóga',
      3,
      false,
      { 0: MENTIONS[0], 1: MENTIONS[1], 2: MENTIONS[2], length: 3 },
    ];

    for (const mentions of wrongCounts) {
      expect(() => readList({ ...PREVIEW, mentions })).toThrow(
        'Give as many "mentions" as "songs" (3), each as search.mjs printed it, or none.',
      );
    }
  });

  // Stands against "reads again what it has read" above: a list read without mentions has
  // `mentions: []`. One of the two has to give.
  it('takes an empty list of mentions as none: it is what a list read without them holds', () => {
    expect(readList({ ...PREVIEW, mentions: [] }).mentions).toEqual([]);
  });

  it('refuses a mention the catalog has no match for, or no id', () => {
    const noMatch = { title: 'Gone', artist: 'Nobody', match: null };
    const unsearched = { title: 'Gone', artist: 'Nobody' };
    const noId = { title: 'Jóga', artist: 'Björk', match: { ...JOGA, id: null } };
    const badId = { title: 'Jóga', artist: 'Björk', match: { ...JOGA, id: '../201' } };

    for (const mention of [noMatch, unsearched, noId, badId]) {
      expect(() => readList({ ...PREVIEW, mentions: [MENTIONS[0], mention, MENTIONS[2]] })).toThrow(
        'Mention 2 needs a "match" with an "id": a song the catalog does not have cannot be swapped in.',
      );
    }
  });

  it('refuses a mention that is one of the songs, or given twice', () => {
    const halo = { title: 'Halo, again', artist: 'Beyoncé', match: HALO };
    const jogaAgain = { title: 'Joga', artist: 'Bjork', match: { ...JOGA, album: null } };

    expect(() => readList({ ...PREVIEW, mentions: [halo, MENTIONS[1], MENTIONS[2]] })).toThrow(
      'Mention 1 is already in the list: a mention is a song the playlist does not have, given once.',
    );
    expect(() => readList({ ...PREVIEW, mentions: [MENTIONS[0], MENTIONS[1], halo] })).toThrow(
      'Mention 3 is already in the list',
    );
    expect(() => readList({ ...PREVIEW, mentions: [MENTIONS[0], jogaAgain, MENTIONS[2]] })).toThrow(
      'Mention 2 is already in the list',
    );
  });

  it('says which mention has no title or artist, or a match that is not one', () => {
    const untitled = { artist: 'Björk', match: JOGA };
    const uncredited = { title: 'Jóga', artist: '\u0000 \u202E', match: JOGA };
    const longTitled = { title: 'a'.repeat(201), artist: 'Björk', match: JOGA };

    for (const mention of [untitled, uncredited, longTitled, null, 'Jóga']) {
      expect(() => readList({ ...PREVIEW, mentions: [MENTIONS[0], mention, MENTIONS[2]] })).toThrow(
        'Mention 2 needs a "title" and an "artist": text of 1 to 200 characters.',
      );
    }
    expect(() =>
      readList({
        ...PREVIEW,
        mentions: [MENTIONS[0], MENTIONS[1], { title: 'Teardrop', artist: 'x', match: 'Teardrop' }],
      }),
    ).toThrow('Mention 3\'s "match" is null or what search.mjs printed');
  });
});

describe('readPreview, on the revision', () => {
  it('reads a list with no revision, left out or null, as one made from no page', () => {
    expect(readList(PREVIEW).revision).toBeNull();
    expect(readList({ ...PREVIEW, revision: null }).revision).toBeNull();
  });

  it('keeps a revision that is zero or a whole number above it', () => {
    expect(readList({ ...PREVIEW, revision: 0 }).revision).toBe(0);
    expect(readList({ ...PREVIEW, revision: 12 }).revision).toBe(12);
    expect(readList({ ...PREVIEW, revision: Number.MAX_SAFE_INTEGER }).revision).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });

  it('refuses any other revision in words', () => {
    const revisions = ['3', -1, 1.5, Number.MAX_SAFE_INTEGER + 1, true, [3], { revision: 3 }];

    for (const revision of revisions) {
      expect(() => readList({ ...PREVIEW, revision })).toThrow(
        '"revision" is the number preview.mjs --state printed, or left out.',
      );
    }
  });
});

describe('replaceSong', () => {
  it('exchanges one song of the playlist and one mention, and nothing else', () => {
    const arrangement = buildSentArrangement(SWAPPABLE);

    const swapped = makeSwap(arrangement, 2, 3);

    expect(swapped.preview).toBe(arrangement.preview);
    expect(swapped.songSlots).toEqual([0, 5, 2]);
    expect(swapped.mentionSlots).toEqual([3, 4, 1]);
    const list = buildPageList(swapped, 1);
    expect(list.songs.map((song) => song.title)).toEqual(['Halo', 'Teardrop', 'Missing']);
    expect(list.mentions.map((song) => song.title)).toEqual([
      'Jóga',
      'Crazy in Love',
      'Hyperballad',
    ]);
  });

  it('leaves the arrangement it was given as it was', () => {
    const arrangement = buildSentArrangement(SWAPPABLE);
    const copy = structuredClone(arrangement);

    makeSwap(arrangement, 1, 1);

    expect(arrangement).toEqual(copy);
    expect(hasSwaps(arrangement)).toBe(false);
  });

  it('gives null for a position that is not one of the list’s', () => {
    const arrangement = buildSentArrangement(SWAPPABLE);
    const positions = [0, -1, 4, 1.5, Number.NaN, Number.POSITIVE_INFINITY];

    for (const position of positions) {
      expect(replaceSong(arrangement, { songPosition: position, mentionPosition: 1 })).toBeNull();
      expect(replaceSong(arrangement, { songPosition: 1, mentionPosition: position })).toBeNull();
    }
    expect(replaceSong(arrangement, { songPosition: 3, mentionPosition: 3 })).not.toBeNull();
  });

  it('gives null for every position of a list that has no mentions', () => {
    const arrangement = buildSentArrangement(PREVIEW);

    for (const songPosition of [1, 2, 3]) {
      for (const mentionPosition of [0, 1, 2, 3]) {
        expect(replaceSong(arrangement, { songPosition, mentionPosition })).toBeNull();
      }
    }
  });
});

describe('hasSwaps', () => {
  it('is false for a list as it was sent, with mentions or without', () => {
    expect(hasSwaps(buildSentArrangement(PREVIEW))).toBe(false);
    expect(hasSwaps(buildSentArrangement(SWAPPABLE))).toBe(false);
  });

  it('is true after a swap, and false again when the same two are swapped back', () => {
    const arrangement = buildSentArrangement(SWAPPABLE);

    const swapped = makeSwap(arrangement, 1, 2);
    const restored = makeSwap(swapped, 1, 2);

    expect(hasSwaps(swapped)).toBe(true);
    expect(hasSwaps(restored)).toBe(false);
    expect(restored).toEqual(arrangement);
  });
});

describe('buildPageList', () => {
  it('gives one card a song in order: a match with its cover, clip and link, and the ones without', () => {
    const list = buildPageList(buildSentArrangement(PREVIEW), 1);

    expect(list.name).toBe('Sunday, slowly');
    expect(list.summary).toBe('3 songs · 1 with a clip of about 30 seconds');
    expect(list.revision).toBe(1);
    expect(list.mentions).toEqual([]);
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
        swapNote: null,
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
        swapNote: null,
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
        swapNote: null,
      },
    ]);
  });

  it('says what was asked for only under a match spelled another way, case and width aside', () => {
    const arrangement = buildSentArrangement({
      name: 'List',
      songs: [
        { title: 'halo', artist: 'ＢＥＹＯＮＣÉ', match: HALO },
        { title: 'Halo', artist: 'Beyoncé', match: { ...HALO, title: 'Halo (Live)' } },
        { title: 'Halo', artist: 'Beyoncé', match: { ...HALO, artist: 'Cover Band' } },
      ],
    });
    const list = buildPageList(arrangement, 1);

    expect(list.songs.map((song) => song.asked)).toEqual([
      null,
      'Asked for: Halo by Beyoncé',
      'Asked for: Halo by Beyoncé',
    ]);
  });

  it('gives a song the same key after a revision, and two of the same song a key each', () => {
    const other = { ...HALO, id: '2', title: 'Hyperballad' };
    const first = buildPageList(
      buildSentArrangement({
        name: 'List',
        songs: [
          { title: 'Halo', artist: 'Beyoncé', match: HALO },
          { title: 'Hyperballad', artist: 'Björk', match: other },
          { title: 'Halo', artist: 'Beyoncé', match: HALO },
          { title: 'Gone', artist: 'Nobody', match: null },
          { title: 'Gone', artist: 'Nobody', match: null },
        ],
      }),
      1,
    );
    const revised = buildPageList(
      buildSentArrangement({
        name: 'List, revised',
        songs: [
          { title: 'Hyperballad', artist: 'Bjork', match: other },
          { title: 'New', artist: 'Somebody', match: { ...HALO, id: '3' } },
          { title: 'Halo', artist: 'Beyoncé', match: HALO },
        ],
      }),
      2,
    );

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

    const list = buildPageList(buildArrangement(preview), 1);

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
    const list = buildPageList(buildSentArrangement(SWAPPABLE), 3);

    expect(buildPageList(buildSentArrangement(SWAPPABLE), 3)).toEqual(list);
    expect(JSON.stringify(list)).not.toMatch(/token|team ?id|key ?id|bearer|authorization/i);
  });
});

describe('buildPageList, on the honorable mentions and the swaps', () => {
  it('gives one card a mention in order, with keys counted apart from the songs’', () => {
    const list = buildPageList(buildSentArrangement(SWAPPABLE), 1);

    expect(list.songs.map((song) => song.key)).toEqual([
      '1440818839 #1',
      'unnamed Hyperballad Björk #1',
      'missing Missing Nobody #1',
    ]);
    expect(list.mentions).toEqual([
      {
        key: '201 #1',
        isMissing: false,
        title: 'Jóga',
        credit: 'Björk · Homogenic',
        asked: null,
        clipUrl: JOGA.previewUrl,
        songUrl: JOGA.songUrl,
        coverUrl: JOGA.artworkUrl,
        swapNote: null,
      },
      {
        key: '202 #1',
        isMissing: false,
        title: 'Crazy in Love',
        credit: 'Beyoncé',
        asked: null,
        clipUrl: null,
        songUrl: null,
        coverUrl: null,
        swapNote: null,
      },
      {
        key: '203 #1',
        isMissing: false,
        title: 'Teardrop',
        credit: 'Massive Attack · Mezzanine',
        asked: 'Asked for: Tear Drop by Massive Attack',
        clipUrl: TEARDROP.previewUrl,
        songUrl: TEARDROP.songUrl,
        coverUrl: TEARDROP.artworkUrl,
        swapNote: null,
      },
    ]);
  });

  it('says in the summary how many mentions there are to swap in, when there are any', () => {
    const single = buildSentArrangement({
      name: 'List',
      songs: [PREVIEW.songs[0]],
      mentions: [MENTIONS[0]],
    });

    expect(buildPageList(buildSentArrangement(PREVIEW), 1).summary).toBe(
      '3 songs · 1 with a clip of about 30 seconds',
    );
    expect(buildPageList(single, 1).summary).toBe(
      '1 song · 1 with a clip of about 30 seconds · 1 honorable mention to swap in',
    );
    expect(buildPageList(buildSentArrangement(SWAPPABLE), 1).summary).toBe(
      '3 songs · 1 with a clip of about 30 seconds · 3 honorable mentions to swap in',
    );
  });

  it('carries the revision it is given', () => {
    const arrangement = buildSentArrangement(SWAPPABLE);

    expect(buildPageList(arrangement, 0).revision).toBe(0);
    expect(buildPageList(arrangement, 7).revision).toBe(7);
    expect(buildPageList(makeSwap(arrangement, 1, 1), 8).revision).toBe(8);
  });

  it('says on a swapped-in song which one it replaced, and on the one that went out where it was', () => {
    const list = buildPageList(makeSwap(buildSentArrangement(SWAPPABLE), 1, 2), 2);

    expect(list.songs.map((song) => song.title)).toEqual([
      'Crazy in Love',
      'Hyperballad',
      'Missing',
    ]);
    expect(list.songs.map((song) => song.swapNote)).toEqual(['Replaced Halo', null, null]);
    expect(list.mentions.map((song) => song.title)).toEqual(['Jóga', 'Halo', 'Teardrop']);
    expect(list.mentions.map((song) => song.swapNote)).toEqual([null, 'Was in the playlist', null]);
  });

  it('names the replaced song by the catalog’s title, or as asked when it had no match', () => {
    const arrangement = buildSentArrangement({
      name: 'List',
      songs: [
        { title: 'That Beyoncé ballad', artist: 'Beyoncé', match: HALO },
        { title: 'Missing', artist: 'Nobody', match: null },
      ],
      mentions: [MENTIONS[0], MENTIONS[1]],
    });

    const list = buildPageList(makeSwap(makeSwap(arrangement, 1, 1), 2, 2), 3);

    expect(list.songs.map((song) => song.swapNote)).toEqual(['Replaced Halo', 'Replaced Missing']);
    expect(list.mentions.map((song) => song.swapNote)).toEqual([
      'Was in the playlist',
      'Was in the playlist',
    ]);
    expect(list.mentions[1]).toMatchObject({ isMissing: true, title: 'Missing' });
  });

  it('clears both notes when the two are swapped back', () => {
    const arrangement = buildSentArrangement(SWAPPABLE);

    const restored = makeSwap(makeSwap(arrangement, 1, 2), 1, 2);

    expect(buildPageList(restored, 1)).toEqual(buildPageList(arrangement, 1));
    const cards = [...buildPageList(restored, 1).songs, ...buildPageList(restored, 1).mentions];
    expect(cards.map((song) => song.swapNote)).toEqual([null, null, null, null, null, null]);
  });

  it('says after a chain of swaps what each place was sent with, not what was last there', () => {
    const first = makeSwap(buildSentArrangement(SWAPPABLE), 1, 1);
    // Mention 1 is now the song that was sent first.
    const second = makeSwap(first, 2, 1);

    const list = buildPageList(second, 3);

    expect(list.songs.map((song) => song.title)).toEqual(['Jóga', 'Halo', 'Missing']);
    expect(list.songs.map((song) => song.swapNote)).toEqual([
      'Replaced Halo',
      'Replaced Hyperballad',
      null,
    ]);
    expect(list.mentions.map((song) => song.title)).toEqual([
      'Hyperballad',
      'Crazy in Love',
      'Teardrop',
    ]);
    expect(list.mentions.map((song) => song.swapNote)).toEqual(['Was in the playlist', null, null]);
  });

  it('keeps a song’s key when a swap moves it', () => {
    const list = buildPageList(makeSwap(buildSentArrangement(SWAPPABLE), 1, 2), 2);

    expect(list.songs.map((song) => song.key)).toEqual([
      '202 #1',
      'unnamed Hyperballad Björk #1',
      'missing Missing Nobody #1',
    ]);
    expect(list.mentions.map((song) => song.key)).toEqual(['201 #1', '1440818839 #1', '203 #1']);
  });

  it('counts in the summary the clips of the playlist as it is arranged', () => {
    const arrangement = buildSentArrangement(SWAPPABLE);

    expect(buildPageList(makeSwap(arrangement, 1, 2), 2).summary).toBe(
      '3 songs · 0 with a clip of about 30 seconds · 3 honorable mentions to swap in',
    );
    expect(buildPageList(makeSwap(arrangement, 2, 1), 2).summary).toBe(
      '3 songs · 2 with a clip of about 30 seconds · 3 honorable mentions to swap in',
    );
  });

  it('shows after any swaps the cards it showed before and no other: a swap adds no text and no address', () => {
    const arrangement = buildSentArrangement({
      ...SWAPPABLE,
      mentions: [
        MENTIONS[0],
        {
          title: 'Crazy in Love',
          artist: 'Beyoncé',
          match: {
            ...CRAZY,
            previewUrl: 'https://evil.example/clip.m4a',
            songUrl: 'javascript:alert(document.domain)',
            artworkUrl: 'https://music.apple.com.evil.example/cover.jpg',
          },
        },
        MENTIONS[2],
      ],
    });
    const sentCards = buildSortedCards(buildPageList(arrangement, 0));
    expect(sentCards).toHaveLength(6);

    let current = arrangement;
    for (let step = 0; step < 40; step += 1) {
      current = makeSwap(current, ((step * 7) % 3) + 1, ((step * 5) % 3) + 1);
      const list = buildPageList(current, step + 1);

      expect(buildSortedCards(list)).toEqual(sentCards);
      expect(list.songs).toHaveLength(3);
      expect(list.mentions).toHaveLength(3);
      expect(JSON.stringify(list)).not.toMatch(/evil\.example|javascript:/);
    }
  });
});

describe('buildCurrentList', () => {
  it('gives an empty list with the revision before the first list', () => {
    expect(buildCurrentList(null, 0)).toEqual({
      revision: 0,
      name: null,
      trackIds: [],
      songs: [],
      mentions: [],
    });
  });

  it('lists a list as it was sent: the catalog’s spelling, or what was asked with no id', () => {
    expect(buildCurrentList(buildSentArrangement(SWAPPABLE), 1)).toEqual({
      revision: 1,
      name: 'Sunday, slowly',
      trackIds: ['1440818839'],
      songs: [
        {
          title: 'Halo',
          artist: 'Beyoncé',
          id: '1440818839',
          asked: 'Asked for: Halo by Beyonce',
          replaced: null,
        },
        {
          title: 'Hyperballad',
          artist: 'Björk',
          id: null,
          asked: 'Asked for: Hyperballad by Bjork',
          replaced: null,
        },
        { title: 'Missing', artist: 'Nobody', id: null, asked: null, replaced: null },
      ],
      mentions: [
        { title: 'Jóga', artist: 'Björk', id: '201', asked: null, wasInPlaylist: false },
        { title: 'Crazy in Love', artist: 'Beyoncé', id: '202', asked: null, wasInPlaylist: false },
        {
          title: 'Teardrop',
          artist: 'Massive Attack',
          id: '203',
          asked: 'Asked for: Tear Drop by Massive Attack',
          wasInPlaylist: false,
        },
      ],
    });
    expect(buildCurrentList(buildSentArrangement(PREVIEW), 5)).toMatchObject({
      revision: 5,
      trackIds: ['1440818839'],
      mentions: [],
    });
  });

  it('lists after a swap the song that came in, the one it replaced and the one that went out', () => {
    const swapped = makeSwap(buildSentArrangement(SWAPPABLE), 1, 2);

    expect(buildCurrentList(swapped, 2)).toEqual({
      revision: 2,
      name: 'Sunday, slowly',
      trackIds: ['202'],
      songs: [
        {
          title: 'Crazy in Love',
          artist: 'Beyoncé',
          id: '202',
          asked: null,
          replaced: {
            title: 'Halo',
            artist: 'Beyoncé',
            id: '1440818839',
            asked: 'Asked for: Halo by Beyonce',
          },
        },
        {
          title: 'Hyperballad',
          artist: 'Björk',
          id: null,
          asked: 'Asked for: Hyperballad by Bjork',
          replaced: null,
        },
        { title: 'Missing', artist: 'Nobody', id: null, asked: null, replaced: null },
      ],
      mentions: [
        { title: 'Jóga', artist: 'Björk', id: '201', asked: null, wasInPlaylist: false },
        {
          title: 'Halo',
          artist: 'Beyoncé',
          id: '1440818839',
          asked: 'Asked for: Halo by Beyonce',
          wasInPlaylist: true,
        },
        {
          title: 'Teardrop',
          artist: 'Massive Attack',
          id: '203',
          asked: 'Asked for: Tear Drop by Massive Attack',
          wasInPlaylist: false,
        },
      ],
    });
  });

  it('gives the ids to save in the playlist’s order, and names a replaced song that had no match', () => {
    const swapped = makeSwap(makeSwap(buildSentArrangement(SWAPPABLE), 1, 2), 3, 1);

    const list = buildCurrentList(swapped, 3);

    expect(list.trackIds).toEqual(['202', '201']);
    expect(list.songs[2]).toEqual({
      title: 'Jóga',
      artist: 'Björk',
      id: '201',
      asked: null,
      replaced: { title: 'Missing', artist: 'Nobody', id: null, asked: null },
    });
    expect(list.mentions).toEqual([
      { title: 'Missing', artist: 'Nobody', id: null, asked: null, wasInPlaylist: true },
      {
        title: 'Halo',
        artist: 'Beyoncé',
        id: '1440818839',
        asked: 'Asked for: Halo by Beyonce',
        wasInPlaylist: true,
      },
      {
        title: 'Teardrop',
        artist: 'Massive Attack',
        id: '203',
        asked: 'Asked for: Tear Drop by Massive Attack',
        wasInPlaylist: false,
      },
    ]);
  });

  it('says what was asked for of a song, a mention and a replaced song spelled another way, and of no other', () => {
    const live = { ...HALO, id: '301', title: 'Halo (Live)' };
    const cover = { ...HALO, id: '302', artist: 'Cover Band' };
    const arrangement = buildSentArrangement({
      name: 'List',
      songs: [
        { title: 'Halo', artist: 'Beyoncé', match: live },
        { title: 'halo', artist: 'ＢＥＹＯＮＣÉ', match: HALO },
      ],
      mentions: [
        { title: 'Halo', artist: 'Beyoncé', match: cover },
        { title: 'ＪÓＧＡ', artist: 'björk', match: JOGA },
      ],
    });
    const asked = 'Asked for: Halo by Beyoncé';

    expect(buildCurrentList(arrangement, 1)).toMatchObject({
      songs: [
        { title: 'Halo (Live)', id: '301', asked, replaced: null },
        { title: 'Halo', id: '1440818839', asked: null, replaced: null },
      ],
      mentions: [
        { artist: 'Cover Band', id: '302', asked },
        { title: 'Jóga', id: '201', asked: null },
      ],
    });

    const swapped = makeSwap(makeSwap(arrangement, 1, 2), 2, 1);

    expect(buildCurrentList(swapped, 3)).toEqual({
      revision: 3,
      name: 'List',
      trackIds: ['201', '302'],
      songs: [
        {
          title: 'Jóga',
          artist: 'Björk',
          id: '201',
          asked: null,
          replaced: { title: 'Halo (Live)', artist: 'Beyoncé', id: '301', asked },
        },
        {
          title: 'Halo',
          artist: 'Cover Band',
          id: '302',
          asked,
          replaced: { title: 'Halo', artist: 'Beyoncé', id: '1440818839', asked: null },
        },
      ],
      mentions: [
        { title: 'Halo', artist: 'Beyoncé', id: '1440818839', asked: null, wasInPlaylist: true },
        {
          title: 'Halo (Live)',
          artist: 'Beyoncé',
          id: '301',
          asked,
          wasInPlaylist: true,
        },
      ],
    });
  });

  it('lists a list swapped back as the one that was sent', () => {
    const arrangement = buildSentArrangement(SWAPPABLE);

    const restored = makeSwap(makeSwap(arrangement, 2, 3), 2, 3);

    expect(buildCurrentList(restored, 1)).toEqual(buildCurrentList(arrangement, 1));
  });
});

describe('countClips', () => {
  it('counts the songs that have a clip', () => {
    expect(countClips(buildSentArrangement(PREVIEW))).toBe(1);
  });

  it('counts the songs of the playlist as it is arranged, and no mention', () => {
    const arrangement = buildSentArrangement(SWAPPABLE);

    expect(countClips(arrangement)).toBe(1);
    expect(countClips(makeSwap(arrangement, 1, 2))).toBe(0);
    expect(countClips(makeSwap(arrangement, 2, 1))).toBe(2);
    expect(countClips(makeSwap(makeSwap(arrangement, 2, 1), 3, 3))).toBe(3);
  });
});

// ---- Helpers ----

// Two tag characters: text no page shows and a model reads.
const TAGS = String.fromCodePoint(0xe0049, 0xe0047);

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

const JOGA = {
  id: '201',
  title: 'Jóga',
  artist: 'Björk',
  album: 'Homogenic',
  previewUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview1/v4/joga.m4a',
  songUrl: 'https://music.apple.com/pe/album/joga/3?i=4',
  artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/Music1/v4/joga.jpg/200x200bb.jpg',
};

const CRAZY = {
  id: '202',
  title: 'Crazy in Love',
  artist: 'Beyoncé',
  album: null,
  previewUrl: null,
  songUrl: null,
  artworkUrl: null,
};

const TEARDROP = {
  id: '203',
  title: 'Teardrop',
  artist: 'Massive Attack',
  album: 'Mezzanine',
  previewUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview1/v4/teardrop.m4a',
  songUrl: 'https://music.apple.com/pe/album/teardrop/5?i=6',
  artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/Music1/v4/teardrop.jpg/200x200bb.jpg',
};

// A mention with everything, one with no clip, no cover, no page and no album, and one whose
// match is spelled another way than asked.
const MENTIONS = [
  { title: 'Jóga', artist: 'Björk', match: JOGA },
  { title: 'Crazy in Love', artist: 'Beyoncé', match: CRAZY },
  { title: 'Tear Drop', artist: 'Massive Attack', match: TEARDROP },
];

const SWAPPABLE = { ...PREVIEW, mentions: MENTIONS };

/** What `readPreview` makes of a list given as `preview.mjs` is given it. */
function readList(list: unknown) {
  return readPreview(JSON.stringify(list));
}

/** A list as the server holds it when it has just taken it: checked, with nothing swapped. */
function buildSentArrangement(list: unknown) {
  return buildArrangement(readList(list));
}

/** The arrangement after a swap that the list has the places for. */
function makeSwap(
  arrangement: ReturnType<typeof buildArrangement>,
  songPosition: number,
  mentionPosition: number,
) {
  const swapped = replaceSong(arrangement, { songPosition, mentionPosition });
  if (swapped === null) {
    throw new Error(`The list has no song ${songPosition} or no mention ${mentionPosition}.`);
  }
  return swapped;
}

/**
 * Every card of a page list, songs and mentions, without what a swap may change of one (its key
 * is counted by place, its note says where it was), in an order that is the list's own.
 */
function buildSortedCards(list: ReturnType<typeof buildPageList>) {
  return [...list.songs, ...list.mentions]
    .map((song) => JSON.stringify({ ...song, key: null, swapNote: null }))
    .sort();
}
