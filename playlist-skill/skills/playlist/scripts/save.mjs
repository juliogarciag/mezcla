#!/usr/bin/env node
import { getConfigDirectory } from './lib/config.mjs';
import { FOLDER_NAME, readPlaylist, savePlaylist } from './lib/library.mjs';
import { loadSession, readInput, runScript } from './lib/script.mjs';

/**
 * Saves a playlist to the signed-in user's Apple Music library, in the `mezcla` folder.
 *
 *   node save.mjs playlist.json        or        echo '{...}' | node save.mjs
 *
 * Input, as JSON: { "name", "description", "trackIds" }, the ids being the ones search.mjs gave.
 * Output, as JSON: what was saved and where. Every run creates a new playlist.
 */

runScript(async () => {
  const playlist = readPlaylist(await readInput(process.argv));
  const session = await loadSession(getConfigDirectory());
  const saved = await savePlaylist(session, playlist);
  const report = {
    name: playlist.name,
    trackCount: playlist.trackIds.length,
    folder: FOLDER_NAME,
    ...saved,
  };
  console.log(JSON.stringify(report, null, 2));
});
