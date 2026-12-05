#!/usr/bin/env node
import { fetchStorefront } from './lib/apple-music-api.mjs';
import { readSongs, searchSongs } from './lib/catalog-search.mjs';
import { getConfigDirectory } from './lib/config.mjs';
import { loadSession, readInput, runScript } from './lib/script.mjs';

/**
 * Looks songs up in Apple Music's catalog, in the storefront of the signed-in user.
 *
 *   node search.mjs songs.json        or        echo '[...]' | node search.mjs
 *
 * Input: a JSON array of { "title", "artist" }. Output, as JSON: the storefront, how many were
 * found, and for each song its match (with the id save.mjs takes), whether the match is by the
 * artist asked for, and a few alternatives.
 */

runScript(async () => {
  const songs = readSongs(await readInput(process.argv));
  const session = await loadSession(getConfigDirectory());
  const storefront = await fetchStorefront(session);
  const results = await searchSongs(session, storefront, songs);
  const matchedCount = results.filter((result) => result.match !== null).length;
  const report = { storefront, songCount: results.length, matchedCount, results };
  console.log(JSON.stringify(report, null, 2));
});
