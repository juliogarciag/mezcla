import { describe, expect, it } from 'vitest';

import {
  CLIP_SOURCE,
  COVER_SOURCE,
  findArtworkUrl,
  findClipUrl,
  findCoverUrl,
  findSongUrl,
} from './apple-url.mjs';

const CLIP =
  'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview122/v4/72/mzaf_1.plus.aac.p.m4a';
const SONG = 'https://music.apple.com/us/album/entropy/1613600183?i=1613600188';
const COVER = 'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/a.png/200x200bb.jpg';

describe('the three kinds of address', () => {
  it('lets each of Apple’s through as it is, on the hosts of its kind only', () => {
    expect(findClipUrl(CLIP)).toBe(CLIP);
    expect(findSongUrl(SONG)).toBe(SONG);
    expect(findCoverUrl(COVER)).toBe(COVER);

    expect(findClipUrl(SONG)).toBeNull();
    expect(findClipUrl(COVER)).toBeNull();
    expect(findSongUrl(CLIP)).toBeNull();
    expect(findSongUrl(COVER)).toBeNull();
    expect(findCoverUrl(CLIP)).toBeNull();
    expect(findCoverUrl(SONG)).toBeNull();
  });

  it('gives null for another of Apple’s hosts: a kind has its own', () => {
    expect(findClipUrl('https://appleid.apple.com/clip.m4a')).toBeNull();
    expect(findClipUrl('https://itunes.apple.com/clip.m4a')).toBeNull();
    expect(findSongUrl('https://geo.music.apple.com/us/song/1')).toBeNull();
    expect(findSongUrl('https://apple.com/')).toBeNull();
    expect(findCoverUrl('https://mzstatic.com/a.jpg')).toBeNull();
  });

  it.each([
    ['plain http', 'http://music.apple.com/us/song/1'],
    ['a script', 'javascript:alert(document.domain)'],
    ['a data address', 'data:text/html,<script>alert(1)</script>'],
    ['a file', 'file:///etc/passwd'],
    ['another host', 'https://example.org/clip.m4a'],
    ['a host that only ends like Apple', 'https://notmusic.apple.com.example.org/'],
    ['a host that only starts like Apple', 'https://music.apple.com.example.org/clip.m4a'],
    ['a host with a dot after it', 'https://music.apple.com./us/song/1'],
    ['Apple as the user name', 'https://music.apple.com@example.org/clip.m4a'],
    ['a user name on Apple', 'https://someone@music.apple.com/clip.m4a'],
    ['a password on Apple', 'https://someone:secret@music.apple.com/clip.m4a'],
    ['a port', 'https://music.apple.com:8443/clip.m4a'],
    ['no scheme', '//music.apple.com/clip.m4a'],
    ['a path', '/Users/someone/clip.m4a'],
    ['nothing', ''],
    ['a number', 12],
    ['null', null],
    ['a list', ['https://music.apple.com/']],
    ['an address too long to be one', `https://music.apple.com/${'a'.repeat(2000)}`],
  ])('gives null for %s', (_reason, value) => {
    expect(findSongUrl(value)).toBeNull();
    expect(findClipUrl(value)).toBeNull();
    expect(findCoverUrl(value)).toBeNull();
  });

  it('gives the address as the parser spells it, so nothing after it is read as markup', () => {
    expect(findSongUrl('https://MUSIC.apple.com/a b"><script>')).toBe(
      'https://music.apple.com/a%20b%22%3E%3Cscript%3E',
    );
    // A browser reads a backslash as a slash, and so does the parser: the host is still Apple's.
    expect(findSongUrl('https://music.apple.com\\@example.org/')).toBe(
      'https://music.apple.com/@example.org/',
    );
  });

  it('writes as escapes what would end a markdown link or an attribute early', () => {
    expect(findSongUrl('https://music.apple.com/a)[click](https://evil.example/x')).toBe(
      'https://music.apple.com/a%29%5Bclick%5D%28https://evil.example/x',
    );
    expect(findSongUrl("https://music.apple.com/a?b=(c)&d=[e]'`<f>#(g) h")).toBe(
      'https://music.apple.com/a?b=%28c%29&d=%5Be%5D%27%60%3Cf%3E#%28g%29%20h',
    );
  });
});

describe('findArtworkUrl', () => {
  it('fills the size and the format into the template Apple gives', () => {
    expect(findArtworkUrl('https://is1-ssl.mzstatic.com/image/a.png/{w}x{h}bb.jpg')).toBe(
      'https://is1-ssl.mzstatic.com/image/a.png/200x200bb.jpg',
    );
    expect(findArtworkUrl('https://is1-ssl.mzstatic.com/image/a.png/{w}x{h}bb.{f}')).toBe(
      'https://is1-ssl.mzstatic.com/image/a.png/200x200bb.jpg',
    );
  });

  it('gives null for a template that is not on the covers’ hosts, or is not text', () => {
    expect(findArtworkUrl('https://example.org/{w}x{h}.jpg')).toBeNull();
    expect(findArtworkUrl('https://music.apple.com/{w}x{h}.jpg')).toBeNull();
    expect(findArtworkUrl(undefined)).toBeNull();
    expect(findArtworkUrl({ url: 'https://is1-ssl.mzstatic.com/a.jpg' })).toBeNull();
  });
});

describe('what a content security policy is given', () => {
  it('names the hosts of clips and of covers, https only', () => {
    expect(CLIP_SOURCE).toBe('https://*.itunes.apple.com');
    expect(COVER_SOURCE).toBe('https://*.mzstatic.com');
  });
});
