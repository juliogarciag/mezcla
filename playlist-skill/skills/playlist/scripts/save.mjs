#!/usr/bin/env node
import { getConfigDirectory } from './lib/config.mjs';
import { buildSaveReport, readPlaylist } from './lib/library.mjs';
import { loadSession, readInput, runScript } from './lib/script.mjs';

/**
 * Saves a playlist to the signed-in user's Apple Music library, in the `mezcla` folder.
 *
 *   echo '{ "name": "...", "trackIds": ["..."] }' | node save.mjs
 *
 * Input, on standard input: { "name", "description", "trackIds" }, the ids being the ones
 * search.mjs gave. Output, as JSON: what was sent and where. Every run creates a new playlist.
 */

runScript(async () => {
  const playlist = readPlaylist(await readInput());
  const session = await loadSession(getConfigDirectory());
  console.log(JSON.stringify(await buildSaveReport(session, playlist), null, 2));
});
