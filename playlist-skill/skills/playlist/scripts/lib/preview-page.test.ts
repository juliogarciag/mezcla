import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  buildPreviewPage,
  countClips,
  openPreviewPage,
  readPreview,
  writePreviewPage,
} from './preview-page.mjs';

describe('readPreview', () => {
  it('reads a name and the songs as search.mjs printed them, keeping what the page shows', () => {
    const preview = readPreview(
      JSON.stringify({
        name: ' Sunday, slowly ',
        songs: [
          {
            title: 'Halo',
            artist: 'Beyoncé',
            match: { ...HALO, id: '1', releaseDate: '2008-11-14' },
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
  });
});

describe('buildPreviewPage', () => {
  it('lists every song in order: a match with its cover, clip and link, and the ones without', () => {
    const page = buildPreviewPage(PREVIEW);

    expect(page).toContain('<h1>Sunday, slowly</h1>');
    expect(page).toContain('3 songs · 1 with a clip of about 30 seconds');
    const rows = readRows(page);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('<span class="position">1</span>');
    expect(rows[0]).toContain('<p class="title">Halo</p>');
    expect(rows[0]).toContain('<p class="credit">Beyoncé · I Am... Sasha Fierce</p>');
    expect(rows[0]).toContain(`<img class="cover" src="${HALO.artworkUrl}"`);
    expect(rows[0]).toContain(`<audio controls preload="none" src="${HALO.previewUrl}"`);
    expect(rows[0]).toContain(
      `<a href="${HALO.songUrl}" target="_blank" rel="noopener noreferrer">`,
    );
    expect(rows[1]).toContain('<p class="title">Hyperballad</p>');
    expect(rows[1]).toContain('<p class="credit">Björk</p>');
    expect(rows[1]).toContain('No clip for this song');
    expect(rows[1]).not.toContain('<audio');
    expect(rows[1]).not.toContain('<img');
    expect(rows[1]).not.toContain('<a ');
    expect(rows[2]).toContain('class="song is-missing"');
    expect(rows[2]).toContain('<p class="title">Missing</p>');
    expect(rows[2]).toContain('No match in Apple Music');
    expect(rows[2]).not.toContain('<audio');
  });

  it('writes what came from the catalog as text, wherever it lands', () => {
    const markup = '<img src=x onerror="alert(1)">\'</title></style><script>alert(2)</script>&amp;';
    const page = buildPreviewPage({
      name: markup,
      songs: [
        { title: markup, artist: markup, match: null },
        {
          title: 'Asked',
          artist: 'Asked',
          match: { ...HALO, title: markup, artist: markup, album: markup },
        },
      ],
    });

    const encoded =
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&lt;/title&gt;&lt;/style&gt;&lt;script&gt;alert(2)&lt;/script&gt;&amp;amp;';
    expect(page).toContain(`<title>${encoded} · Mezcla preview</title>`);
    expect(page).toContain(`<h1>${encoded}</h1>`);
    expect(page).toContain(`<p class="title">${encoded}</p>`);
    expect(page).toContain(`<p class="credit">${encoded} · ${encoded}</p>`);
    expect(page).toContain(`aria-label="Clip of ${encoded} by ${encoded}"`);
    expect(page).not.toContain('onerror="');
    expect(page).not.toContain('alert(2)</script>');
    // The page's own script and style are the only ones.
    expect(page.match(/<script/g)).toHaveLength(1);
    expect(page.match(/<style/g)).toHaveLength(1);
    expect(page.match(/<img/g)).toHaveLength(1);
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
        ],
      }),
    );

    const page = buildPreviewPage(preview);

    expect(page).not.toContain('evil.example');
    expect(page).not.toContain('javascript:');
    expect(page).not.toContain('data:');
    expect(page).not.toContain('http://');
    expect(page).not.toContain('<audio');
    expect(page).not.toContain('<img');
    expect(page).not.toContain('<a ');
    expect(readRows(page)).toHaveLength(2);
  });

  it('allows its own script and style by their hashes, Apple’s clips and covers, and nothing else', () => {
    const page = buildPreviewPage(PREVIEW);

    const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(page)?.[1];
    const script = /<script>([\s\S]*?)<\/script>/.exec(page)?.[1] ?? '';
    const style = /<style>([\s\S]*?)<\/style>/.exec(page)?.[1] ?? '';
    const apple =
      'https://apple.com https://*.apple.com https://mzstatic.com https://*.mzstatic.com';
    expect(policy?.split('; ')).toEqual([
      'default-src &#39;none&#39;',
      `img-src ${apple}`,
      `media-src ${apple}`,
      `style-src &#39;${hashContent(style)}&#39;`,
      `script-src &#39;${hashContent(script)}&#39;`,
      'base-uri &#39;none&#39;',
      'form-action &#39;none&#39;',
    ]);
    // The policy comes before anything it governs, and no element carries a style or a handler.
    expect(page.indexOf('Content-Security-Policy')).toBeLessThan(page.indexOf('<style>'));
    expect(page).not.toMatch(/\sstyle=/);
    expect(page).not.toMatch(/\son[a-z]+=/);
    expect(page).toContain('<meta name="referrer" content="no-referrer">');
  });

  it('loads nothing but the clips and the covers, and holds no word of a key or a token', () => {
    const page = buildPreviewPage(PREVIEW);

    // The policy names hosts, not addresses: every address is in the body.
    const body = page.slice(page.indexOf('<body>'));
    expect(page.slice(0, page.indexOf('<body>'))).not.toMatch(/\s(?:src|href)=/);
    const addresses = body.match(/https?:\/\/[^\s"'<)]+/g) ?? [];
    expect([...new Set(addresses)].sort()).toEqual(
      [HALO.artworkUrl, HALO.previewUrl, HALO.songUrl].sort(),
    );
    expect(page).not.toMatch(/<link|@import|url\(|<iframe|<form|fetch\(|XMLHttpRequest|sendBeacon/);
    expect(page).not.toMatch(/token|team ?id|key ?id|bearer|authorization/i);
  });

  it('is the same page for the same list: nothing of the moment or the machine is in it', () => {
    expect(buildPreviewPage(PREVIEW)).toBe(buildPreviewPage(PREVIEW));
  });
});

describe('countClips', () => {
  it('counts the songs that have a clip', () => {
    expect(countClips(PREVIEW)).toBe(1);
  });
});

describe('writePreviewPage', () => {
  it('writes the page into a new folder of its own, both readable by the user only', async () => {
    const temporaryDirectory = await makeTemporaryDirectory();

    const pagePath = await writePreviewPage(PREVIEW, {
      temporaryDirectory,
      keptOutDirectories: [],
    });
    const secondPath = await writePreviewPage(PREVIEW, {
      temporaryDirectory,
      keptOutDirectories: [],
    });

    expect(dirname(dirname(pagePath))).toBe(temporaryDirectory);
    expect(pagePath).toMatch(/\/mezcla-preview-[^/]+\/preview\.html$/);
    expect(secondPath).not.toBe(pagePath);
    expect(await readFile(pagePath, 'utf8')).toBe(buildPreviewPage(PREVIEW));
    expect((await stat(pagePath)).mode & 0o777).toBe(0o600);
    expect((await stat(dirname(pagePath))).mode & 0o777).toBe(0o700);
  });

  it('refuses a temporary folder inside a folder the page is kept out of, and writes nothing', async () => {
    const configDirectory = await makeTemporaryDirectory();
    const temporaryDirectory = join(configDirectory, 'tmp');
    await mkdir(temporaryDirectory);

    await expect(
      writePreviewPage(PREVIEW, { temporaryDirectory, keptOutDirectories: [configDirectory] }),
    ).rejects.toThrow('Set TMPDIR to another folder');
    await expect(
      writePreviewPage(PREVIEW, {
        temporaryDirectory: configDirectory,
        keptOutDirectories: [configDirectory],
      }),
    ).rejects.toThrow('Set TMPDIR to another folder');
    expect(await readdir(temporaryDirectory)).toEqual([]);
  });
});

describe('openPreviewPage', () => {
  it('hands the path to the system’s opener as one argument, and says whether it worked', async () => {
    const calls: unknown[][] = [];
    const makeRunFile = (error: Error | null) =>
      ((command: string, args: string[], finish: (error: Error | null) => void) => {
        calls.push([command, args]);
        finish(error);
      }) as unknown as typeof import('node:child_process').execFile;
    const pagePath = '/tmp/mezcla-preview-a b/preview.html';

    const isOpenedOnMac = await openPreviewPage(pagePath, {
      platform: 'darwin',
      runFile: makeRunFile(null),
    });
    const isOpenedElsewhere = await openPreviewPage(pagePath, {
      platform: 'linux',
      runFile: makeRunFile(new Error('spawn xdg-open ENOENT')),
    });

    expect(isOpenedOnMac).toBe(true);
    expect(isOpenedElsewhere).toBe(false);
    expect(calls).toEqual([
      ['open', [pagePath]],
      ['xdg-open', [pagePath]],
    ]);
  });
});

// ---- Helpers ----

const HALO = {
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

function readRows(page: string): string[] {
  return page.match(/<li class="song[\s\S]*?<\/li>/g) ?? [];
}

function hashContent(content: string): string {
  return `sha256-${createHash('sha256').update(content).digest('base64')}`;
}

// As the system spells it: on a Mac the temporary folder is reached through a link.
async function makeTemporaryDirectory(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), 'mezcla-preview-test-')));
}
