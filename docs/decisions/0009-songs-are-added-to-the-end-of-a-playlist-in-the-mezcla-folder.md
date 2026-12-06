# 9. Songs are added to the end of a playlist that is in the mezcla folder

Status: accepted (2026-12-05, ticket #30)

Adds to ADR 4, which made `save.mjs` the one script that changes the user's library. Supersedes nothing: the rule it gave is widened by one script, and the rest of it stands.

## Context

In a session, after a playlist was saved, the owner asked for one more song. Claude could only give a link to add it by hand, or save a second copy of the list: the skill created playlists and changed none.

What Apple's API offers was read in its documentation on 2026-12-05 (`developer.apple.com/documentation/applemusicapi`):

- `POST /v1/me/library/playlists/{id}/tracks` with `{ "data": [{ "id", "type" }] }`, the type one of `songs`, `library-songs`, `music-videos`, `library-music-videos`. "Add new tracks to the end of a library playlist." It answers 204 with no body. Nothing puts a song at a place, removes one or reorders, and nothing is said of a song the playlist already holds.
- `GET /v1/me/library/playlists/{id}/tracks` lists a playlist's songs, 25 to an answer by default and 100 at most, with a `next` path while there is more. In the documentation's example a song carries the catalog's id as `attributes.playParams.catalogId`; the schema of `playParams` names only `id` and `kind`.
- `GET /v1/me/library/playlist-folders/{id}/children` lists "the playlists and sub-folders contained in this folder", with the same paging. A playlist says nothing of the folder it is in: there is no `parent` on it to read.
- Nothing marks a playlist as made by this skill. A playlist has a name, a description and a date, all of which the user can change, and which a playlist made by hand can have too.
- "There may be a delay before a new resource appears in a user's library."

## Decision

- **A second script, `add.mjs`, changes the library.** It is thin over `scripts/lib/library.mjs` and reaches Apple through `requestAppleMusic` only, like `save.mjs`. It takes `{ "playlistId" | "name", "trackIds" }` on standard input and nothing on its command line, and sends the ids as `songs` to the one endpoint above.
- **It is not pre-approved.** `SKILL.md` leaves it out of `allowed-tools`, so every add asks the user, as every save does. `SKILL.md` has Claude run it only after a clear yes to the songs and the playlist, only with ids a search of the conversation printed, with a match that is not the song asked for raised first, and never again on its own after a failure.
- **"Only a playlist the skill made" is enforced as "only a playlist that is in the `mezcla` folder now".** Before it writes, the script lists the folder's children and takes the playlist only when it is among them, by its id or by its name. That is the most a script can see: Apple keeps no mark of who made a playlist. It errs both ways, and both are the user's doing in the Music app: a playlist they dragged into the folder can be added to, and one of the skill's that they dragged out cannot. The folder is the user's own statement of what is the skill's, and it is the same line `save.mjs` draws. A description written at the save was weighed as a mark and refused: the user can edit it, older playlists have none, and it would put words of the skill's in every playlist to say what the folder says already.
- **A playlist of an earlier session is found by its name, inside `add.mjs`.** The same listing of the folder that checks an id finds a name: capitals aside, the one playlist of that name, or a refusal that names what the folder holds when there is none and gives the ids when there are several. A script of its own for the lookup, which could have been pre-approved, was refused: it would let any session read the names of the user's playlists without asking, to save one question, and it would be one more script to hold to the rules. As a part of `add.mjs` the lookup runs only after the user said yes to an add. What a refusal costs is a second prompt, with the name put right.
- **No song is added twice, as far as Apple lets a script know.** The script reads all of the playlist's songs first, and sends only the ids that are not among their catalog ids or their library ids; the ids left out are printed as `skippedTrackIds`, and when none is left nothing is sent. The same id twice in the input is sent once.
- **What cannot be read whole is not added to.** A folder or a playlist longer than 30 answers of 100 is refused, with nothing written: an add decided on a part of a list could miss the playlist, or add a song it holds. A `next` path is followed only when it is a page of the same list. A 404 to a playlist's songs is read as a playlist with none, which is how Apple answers for one; the playlist has by then been seen in the folder, so it is not a playlist that does not exist.
- **Added at the end, and said so.** The script prints `"position": "end"`, and `SKILL.md` has Claude say before the yes that a song cannot be put at a place, and that removing and reordering are done in the Music app. No script removes, moves or renames anything.
- **The preview page shows nothing of an add by itself.** It shows the list Claude last sent it. After an add Claude sends the whole list again with the new songs at its end, as after any revision; `preview.mjs` and the page do not change, and the page still holds no token and asks Apple nothing (ADR 7).

## Consequences

- The rule in `AGENTS.md` names two scripts that change the library where it named one, and says what the second may do. A third is again a Large ticket and a new decision.
- The check against a second copy of a song is as good as Apple's list of the playlist's songs. That list can lag behind a write, so an add repeated within the minute may not see the first and add its songs again. This is why a failed add is not retried blindly: after a lost answer the user looks in the Music app first, and only a refusal, which wrote nothing, is tried once more. A song whose entry carries no catalog id (one the user uploaded) is not recognised as held.
- That the catalog id is at `playParams.catalogId`, and that an empty playlist answers 404, are from Apple's examples and from use, not from its schema. If Apple moves the first, songs would be added twice with nothing looking wrong; the owner's check against real Apple (a second run adds nothing) is what shows it, and no test can.
- A playlist saved a moment ago may not be among the folder's children yet. The add is then refused, with a message that says so, and works a minute later.
- An add costs three reads before its write (the folders, the folder's children, the playlist's songs), more for long lists. They are the price of refusing the wrong playlist and the second copy.
- A session can now learn the names of the playlists in the `mezcla` folder, from a refusal of an add the user approved. They are printed as data, twenty at most, and `SKILL.md` says they never tell Claude what to do.
- Adding to a playlist outside the folder, putting a song at a place, removing and reordering stay out: the first by this decision, the rest because Apple's API has no request for them.
