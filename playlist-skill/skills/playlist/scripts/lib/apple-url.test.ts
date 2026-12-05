import { describe, expect, it } from 'vitest';

import { APPLE_SOURCES, findAppleUrl, findArtworkUrl } from './apple-url.mjs';

describe('findAppleUrl', () => {
  it.each([
    'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview122/v4/72/mzaf_1.plus.aac.p.m4a',
    'https://music.apple.com/us/album/entropy/1613600183?i=1613600188',
    'https://is1-ssl.mzstatic.com/image/thumb/Music112/v4/a.png/200x200bb.jpg',
    'https://apple.com/',
  ])('lets %s through as it is', (address) => {
    expect(findAppleUrl(address)).toBe(address);
  });

  it.each([
    ['plain http', 'http://music.apple.com/us/song/1'],
    ['a script', 'javascript:alert(document.domain)'],
    ['a data address', 'data:text/html,<script>alert(1)</script>'],
    ['a file', 'file:///etc/passwd'],
    ['another host', 'https://example.org/clip.m4a'],
    ['a host that only ends like Apple', 'https://notapple.com/clip.m4a'],
    ['a host that only starts like Apple', 'https://music.apple.com.example.org/clip.m4a'],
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
    expect(findAppleUrl(value)).toBeNull();
  });

  it('gives the address as the parser spells it, so nothing after it is read as markup', () => {
    expect(findAppleUrl('https://MUSIC.apple.com/a b"><script>')).toBe(
      'https://music.apple.com/a%20b%22%3E%3Cscript%3E',
    );
    // A browser reads a backslash as a slash, and so does the parser: the host is still Apple's.
    expect(findAppleUrl('https://music.apple.com\\@example.org/')).toBe(
      'https://music.apple.com/@example.org/',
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

  it('gives null for a template that is not on one of Apple’s hosts, or is not text', () => {
    expect(findArtworkUrl('https://example.org/{w}x{h}.jpg')).toBeNull();
    expect(findArtworkUrl(undefined)).toBeNull();
    expect(findArtworkUrl({ url: 'https://is1-ssl.mzstatic.com/a.jpg' })).toBeNull();
  });
});

describe('APPLE_SOURCES', () => {
  it('names the same hosts for a content security policy, https only', () => {
    expect(APPLE_SOURCES).toBe(
      'https://apple.com https://*.apple.com https://mzstatic.com https://*.mzstatic.com',
    );
  });
});
