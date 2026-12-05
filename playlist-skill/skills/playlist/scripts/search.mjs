#!/usr/bin/env node
import { buildSearchReport, readSongs } from './lib/catalog-search.mjs';
import { getConfigDirectory } from './lib/config.mjs';
import { loadSession, readInput, runScript } from './lib/script.mjs';

/**
 * Looks songs up in Apple Music's catalog, in the storefront of the signed-in user.
 *
 *   echo '[{ "title": "...", "artist": "..." }]' | node search.mjs [--alternatives]
 *
 * Input, on standard input: a JSON array of { "title", "artist" }. Output, as one line of JSON:
 * the storefront, how many were found, and for each song its match (with the id save.mjs takes)
 * and whether the match's title and artist are the ones asked for. Other results of the search
 * are listed for a match in doubt, and for every song with --alternatives.
 */

runScript(async () => {
  const songs = readSongs(await readInput());
  const session = await loadSession(getConfigDirectory());
  const report = await buildSearchReport(session, songs, {
    hasAlternatives: process.argv.includes('--alternatives'),
  });
  console.log(JSON.stringify(report));
});
