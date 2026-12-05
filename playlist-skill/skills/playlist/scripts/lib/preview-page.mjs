import { createHash } from 'node:crypto';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

import { APPLE_SOURCES, findAppleUrl } from './apple-url.mjs';

/**
 * The page a list is listened to on before it is saved: every song in order with its cover, a
 * player for Apple's clip of it and a link to its page in Apple Music. It is one file, written to
 * a temporary folder and opened from there. It holds no key and no token, since the clips are
 * public; it loads nothing but Apple's clips and covers; and it sends nothing anywhere: what to
 * change is said in the conversation.
 *
 * Everything in it but its own markup came from Apple's catalog through a conversation, so it is
 * text to encode, and an address is used only when `findAppleUrl` lets it through. The content
 * security policy is the second lock: only the page's own script and style run, by their hashes.
 */

const SONG_LIMIT = 300;
const NAME_MAX_LENGTH = 100;
const ASKED_TEXT_MAX_LENGTH = 200;
// The catalog's own titles are longer than what is asked for: "(Remastered 2011) [feat. ...]".
const CATALOG_TEXT_MAX_LENGTH = 300;
const PAGE_FILE_NAME = 'preview.html';
const INPUT_SHAPE = '{ "name", "songs" }, each song as search.mjs printed it';

// Starting one clip stops the one that was playing. `play` does not bubble, so it is caught on
// its way down.
const PAGE_SCRIPT = `document.addEventListener(
  'play',
  (event) => {
    for (const clip of document.querySelectorAll('audio')) {
      if (clip !== event.target) {
        clip.pause();
      }
    }
  },
  true,
);`;

const PAGE_STYLE = `:root {
  color-scheme: light dark;
  --ink: #1d1d1f;
  --soft: #6e6e73;
  --line: #d9d9de;
  --paper: #fbfbfd;
  --card: #ffffff;
  --accent: #c8102e;
}
@media (prefers-color-scheme: dark) {
  :root {
    --ink: #f5f5f7;
    --soft: #a1a1a6;
    --line: #38383d;
    --paper: #111113;
    --card: #1c1c1f;
    --accent: #ff6b81;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 40px 16px 64px;
  background: var(--paper);
  color: var(--ink);
  font: 16px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
}
header, ol { max-width: 860px; margin: 0 auto; }
.eyebrow {
  margin: 0;
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
h1 { margin: 4px 0 8px; font-size: 34px; line-height: 1.15; overflow-wrap: anywhere; }
.summary, .note { margin: 0; color: var(--soft); }
.note { margin-top: 4px; font-size: 14px; }
ol { padding: 0; margin-top: 28px; list-style: none; }
.song {
  display: grid;
  grid-template-columns: 28px 56px minmax(0, 1fr) auto;
  gap: 4px 14px;
  align-items: center;
  padding: 12px 14px;
  margin-bottom: 8px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--card);
}
.position { color: var(--soft); font-variant-numeric: tabular-nums; text-align: right; }
.cover {
  display: block;
  width: 56px;
  height: 56px;
  border-radius: 6px;
  background: var(--line);
  object-fit: cover;
}
.about { min-width: 0; }
.about p { margin: 0; overflow-wrap: anywhere; }
.title { font-weight: 600; }
.credit, .asked, .without { color: var(--soft); font-size: 14px; }
.listen { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; justify-content: flex-end; }
audio { width: 260px; max-width: 100%; height: 36px; }
a { color: var(--accent); font-size: 14px; font-weight: 600; white-space: nowrap; }
.is-missing { border-style: dashed; background: transparent; }
.is-missing .title { font-weight: 400; }
@media (max-width: 640px) {
  .song { grid-template-columns: 28px 56px minmax(0, 1fr); }
  .listen { grid-column: 1 / -1; justify-content: flex-start; }
}`;

/**
 * @typedef {object} PreviewMatch What the catalog has for a song, as much of it as the page shows.
 * @property {string} title
 * @property {string} artist
 * @property {string | null} album
 * @property {string | null} previewUrl
 * @property {string | null} songUrl
 * @property {string | null} artworkUrl
 * @typedef {{ title: string, artist: string, match: PreviewMatch | null }} PreviewSong
 * @typedef {{ name: string, songs: PreviewSong[] }} Preview
 */

/**
 * The list in `preview.mjs`'s input: `{ name, songs }`, each song as `search.mjs` printed it.
 * An address that is not one of Apple's is dropped, and its song is shown without it. Throws
 * with what is wrong with anything else.
 * @param {string} text
 * @returns {Preview}
 */
export function readPreview(text) {
  let preview;
  try {
    preview = JSON.parse(text);
  } catch {
    throw new Error(`The preview is not valid JSON. Give ${INPUT_SHAPE}.`);
  }
  if (!isText(preview?.name, NAME_MAX_LENGTH)) {
    throw new Error(`The preview needs a "name": text of 1 to ${NAME_MAX_LENGTH} characters.`);
  }
  const songs = preview.songs;
  const isList = Array.isArray(songs) && songs.length > 0 && songs.length <= SONG_LIMIT;
  if (!isList) {
    throw new Error(`Give 1 to ${SONG_LIMIT} "songs", each as search.mjs printed it.`);
  }
  return {
    name: preview.name.trim(),
    songs: songs.map((song, index) => readPreviewSong(song, index + 1)),
  };
}

/**
 * The page, whole: one HTML document with its style and its script in it.
 * @param {Preview} preview
 */
export function buildPreviewPage(preview) {
  const clipCount = countClips(preview);
  const policy = [
    "default-src 'none'",
    `img-src ${APPLE_SOURCES}`,
    `media-src ${APPLE_SOURCES}`,
    `style-src '${hashSource(PAGE_STYLE)}'`,
    `script-src '${hashSource(PAGE_SCRIPT)}'`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  const rows = preview.songs.map((song, index) => buildSongRow(song, index + 1));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${encodeHtml(policy)}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${encodeHtml(preview.name)} · Mezcla preview</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<header>
<p class="eyebrow">Mezcla preview</p>
<h1>${encodeHtml(preview.name)}</h1>
<p class="summary">${buildSummary(preview.songs.length, clipCount)}</p>
<p class="note">Nothing is saved yet, and this page sends nothing back: say in the conversation what to change.</p>
</header>
<ol>
${rows.join('\n')}
</ol>
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
}

/**
 * How many songs of the list have a clip to play.
 * @param {Preview} preview
 */
export function countClips(preview) {
  return preview.songs.filter((song) => song.match !== null && song.match.previewUrl !== null)
    .length;
}

/**
 * Writes the page into a new folder of its own, readable by the user only, and gives its path.
 * Refuses a temporary folder that is inside one of `keptOutDirectories`: the page belongs neither
 * with the user's key nor in the skill's own folder.
 * @param {Preview} preview
 * @param {{ temporaryDirectory: string, keptOutDirectories: string[] }} options
 */
export async function writePreviewPage(preview, options) {
  // Both spellings, since on a Mac the temporary folder is reached through a link.
  const spellings = [
    resolve(options.temporaryDirectory),
    await realpath(options.temporaryDirectory),
  ];
  const isKeptOut = options.keptOutDirectories.some((directory) =>
    spellings.some((spelling) => isInside(spelling, resolve(directory))),
  );
  if (isKeptOut) {
    throw new Error(
      `The temporary folder ${options.temporaryDirectory} is inside the skill's own folder or its config folder, and the preview page does not go there. Set TMPDIR to another folder.`,
    );
  }
  const directory = await mkdtemp(join(spellings[1], 'mezcla-preview-'));
  const pagePath = join(directory, PAGE_FILE_NAME);
  await writeFile(pagePath, buildPreviewPage(preview), { mode: 0o600, flag: 'wx' });
  return pagePath;
}

/**
 * Opens the page in the user's default browser and says whether that worked. The path is handed
 * over as one argument, with no shell.
 * @param {string} pagePath
 * @param {{ platform: string, runFile: typeof import('node:child_process').execFile }} options
 * @returns {Promise<boolean>}
 */
export function openPreviewPage(pagePath, options) {
  const command = options.platform === 'darwin' ? 'open' : 'xdg-open';
  return new Promise((finishOpening) => {
    options.runFile(command, [pagePath], (error) => finishOpening(error === null));
  });
}

/**
 * @param {any} song
 * @param {number} position
 * @returns {PreviewSong}
 */
function readPreviewSong(song, position) {
  const isSong =
    isText(song?.title, ASKED_TEXT_MAX_LENGTH) && isText(song?.artist, ASKED_TEXT_MAX_LENGTH);
  if (!isSong) {
    throw new Error(
      `Song ${position} needs a "title" and an "artist": text of 1 to ${ASKED_TEXT_MAX_LENGTH} characters.`,
    );
  }
  return {
    title: song.title.trim(),
    artist: song.artist.trim(),
    match: readPreviewMatch(song.match, position),
  };
}

/**
 * @param {any} match
 * @param {number} position
 * @returns {PreviewMatch | null}
 */
function readPreviewMatch(match, position) {
  const isMissing = match === null || match === undefined;
  if (isMissing) {
    return null;
  }
  const isMatch =
    isText(match.title, CATALOG_TEXT_MAX_LENGTH) && isText(match.artist, CATALOG_TEXT_MAX_LENGTH);
  if (!isMatch) {
    throw new Error(
      `Song ${position}'s "match" is null or what search.mjs printed for it: it needs a "title" and an "artist".`,
    );
  }
  return {
    title: match.title.trim(),
    artist: match.artist.trim(),
    album: isText(match.album, CATALOG_TEXT_MAX_LENGTH) ? match.album.trim() : null,
    previewUrl: findAppleUrl(match.previewUrl),
    songUrl: findAppleUrl(match.songUrl),
    artworkUrl: findAppleUrl(match.artworkUrl),
  };
}

/**
 * @param {PreviewSong} song
 * @param {number} position
 */
function buildSongRow(song, position) {
  const match = song.match;
  if (match === null) {
    return `<li class="song is-missing">
<span class="position">${position}</span>
<div class="cover"></div>
<div class="about">
<p class="title">${encodeHtml(song.title)}</p>
<p class="credit">${encodeHtml(song.artist)}</p>
</div>
<div class="listen"><span class="without">No match in Apple Music</span></div>
</li>`;
  }
  const credit = match.album === null ? match.artist : `${match.artist} · ${match.album}`;
  return `<li class="song">
<span class="position">${position}</span>
${buildCover(match)}
<div class="about">
<p class="title">${encodeHtml(match.title)}</p>
<p class="credit">${encodeHtml(credit)}</p>
</div>
<div class="listen">${buildClip(match)}${buildSongLink(match)}</div>
</li>`;
}

/** @param {PreviewMatch} match */
function buildCover(match) {
  if (match.artworkUrl === null) {
    return '<div class="cover"></div>';
  }
  return `<img class="cover" src="${encodeHtml(match.artworkUrl)}" alt="" width="56" height="56" loading="lazy">`;
}

/** @param {PreviewMatch} match */
function buildClip(match) {
  if (match.previewUrl === null) {
    return '<span class="without">No clip for this song</span>';
  }
  const label = encodeHtml(`Clip of ${match.title} by ${match.artist}`);
  return `<audio controls preload="none" src="${encodeHtml(match.previewUrl)}" aria-label="${label}"></audio>`;
}

/** @param {PreviewMatch} match */
function buildSongLink(match) {
  if (match.songUrl === null) {
    return '';
  }
  return `<a href="${encodeHtml(match.songUrl)}" target="_blank" rel="noopener noreferrer">Apple Music</a>`;
}

/**
 * @param {number} songCount
 * @param {number} clipCount
 */
function buildSummary(songCount, clipCount) {
  const songs = songCount === 1 ? '1 song' : `${songCount} songs`;
  return `${songs} · ${clipCount} with a clip of about 30 seconds`;
}

/**
 * Text as it is written inside an element or a quoted attribute.
 * @param {string} text
 */
function encodeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * What a content security policy names an inline script or style by.
 * @param {string} content
 */
function hashSource(content) {
  return `sha256-${createHash('sha256').update(content).digest('base64')}`;
}

/**
 * Whether a path is a folder or something in it.
 * @param {string} path
 * @param {string} directory
 */
function isInside(path, directory) {
  const route = relative(directory, path);
  const isOutside = route.startsWith('..') || isAbsolute(route);
  return !isOutside;
}

/**
 * @param {unknown} value
 * @param {number} maxLength
 */
function isText(value, maxLength) {
  const isShort = typeof value === 'string' && value.length <= maxLength;
  return isShort && value.trim() !== '';
}
