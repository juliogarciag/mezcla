#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { getConfigDirectory } from './lib/config.mjs';
import { countClips, openPreviewPage, readPreview, writePreviewPage } from './lib/preview-page.mjs';
import { readInput, runScript } from './lib/script.mjs';

/**
 * Writes a page to listen to a matched list on, and opens it in the default browser.
 *
 *   echo '{ "name": "...", "songs": [...] }' | node preview.mjs [--no-open]
 *
 * Input, on standard input: { "name", "songs" }, each song as search.mjs printed it. Output, as
 * JSON: where the page is and how many songs have a clip. It reads no config, asks Apple nothing
 * and changes nothing in the library: the page is one file in a temporary folder.
 */

runScript(async () => {
  const options = process.argv.slice(2);
  const hasOnlyKnownOptions = options.every((option) => option === '--no-open');
  if (!hasOnlyKnownOptions) {
    throw new Error('preview.mjs takes one option, --no-open: the list goes on standard input.');
  }
  const preview = readPreview(await readInput());
  const pagePath = await writePreviewPage(preview, {
    temporaryDirectory: tmpdir(),
    keptOutDirectories: [getConfigDirectory(), fileURLToPath(new URL('../../..', import.meta.url))],
  });
  const shouldOpen = !options.includes('--no-open');
  const isOpened =
    shouldOpen &&
    (await openPreviewPage(pagePath, { platform: process.platform, runFile: execFile }));
  console.log(
    JSON.stringify(
      { pagePath, songCount: preview.songs.length, clipCount: countClips(preview), isOpened },
      null,
      2,
    ),
  );
});
