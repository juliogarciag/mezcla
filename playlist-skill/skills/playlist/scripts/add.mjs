#!/usr/bin/env node
import { getConfigDirectory } from './lib/config.mjs';
import { buildAddReport, readAddition } from './lib/library.mjs';
import { loadSession, readInput, runScript } from './lib/script.mjs';

/**
 * Adds songs to the end of a playlist that is in the `mezcla` folder of the signed-in user's
 * Apple Music library.
 *
 *   echo '{ "playlistId": "p....", "trackIds": ["..."] }' | node add.mjs
 *
 * Input, on standard input: { "playlistId", "trackIds" } with the id save.mjs printed, or
 * { "name", "trackIds" } for a playlist of an earlier session; the track ids being the ones
 * search.mjs gave. Output, as JSON: the playlist, the ids that were added and the ids left out
 * because the playlist already holds them. Apple adds at the end only: a song is put in its place,
 * or removed, in the Music app.
 */

runScript(async () => {
  const addition = readAddition(await readInput());
  const session = await loadSession(getConfigDirectory());
  console.log(JSON.stringify(await buildAddReport(session, addition), null, 2));
});
