---
name: playlist
description: Build a playlist in conversation and save it to the user's Apple Music library. Use when the user asks for a playlist, a mix or songs for a mood, an occasion or an artist, and wants it in Apple Music, or says "mezcla".
argument-hint: "[what the playlist is for]"
allowed-tools: Bash(node ${CLAUDE_SKILL_DIR}/scripts/search.mjs *), Bash(node ${CLAUDE_SKILL_DIR}/scripts/check.mjs)
---

# Mezcla: a playlist, from this conversation to Apple Music

You pick the songs and revise them with the user. The scripts in `${CLAUDE_SKILL_DIR}/scripts` only talk to Apple Music: they look songs up in the catalog and save the playlist into a folder named `mezcla` in the user's library. They need Node 20 or later and nothing installed.

## Rules that hold throughout

- **Never read, print, copy or ask for** the files in `~/.config/mezcla/` (`config.jsonc`, `private-key.p8`, `user-token.json`). They hold the user's Apple key and their Apple Music sign-in. The scripts read them; you never do. When a script says something there needs fixing, tell the user which file and what the script said, and let them edit it.
- **Save only on a clear yes** to the final list. `save.mjs` creates a new playlist every time it runs: never run it twice for the same list, and never to "try".
- Only run the four scripts below, as they are written. Do not call Apple's API yourself.

## A session

1. **Ask what they want**, unless they already said: the mood or occasion, about how many songs (20 when they don't say), anything to include or avoid. One short question at most; if the request is clear, go straight to a list.
2. **Propose the list** as a numbered `Artist — Title` list with a name for the playlist. Pick real, released songs you are sure exist; prefer the well-known recording over live takes and remasters unless asked. Order it the way it should be listened to.
3. **Match it** in Apple Music's catalog (see *Search* below). Do this right after proposing; do not wait to be asked.
4. **Show what the catalog has**, briefly:
   - songs with no match (`"match": null`), and what you suggest in their place;
   - matches worth a look: `"isArtistMatch": false` (a cover, or another song of the same name), or a matched title or album that is a live, karaoke, re-recorded or "tribute" version when the original was meant. Check `alternatives` first: a better version is often there, and you can use its `id` without searching again.
   - Do not repeat the whole list when all is well: say how many matched and show only the exceptions.
5. **Revise in conversation.** Swap, add, remove and reorder as the user asks. Search only the songs that are new; keep the ids you already have.
6. **Save on a yes** (see *Save*), then say the playlist's name, how many songs it has, and that it is in the `mezcla` folder of their library. It can take a minute to show up in the Music app.

## Search

Give the songs as JSON on standard input: an array of 1 to 100 `{ "title", "artist" }`.

```bash
node ${CLAUDE_SKILL_DIR}/scripts/search.mjs <<'JSON'
[
  { "title": "Hyperballad", "artist": "Björk" },
  { "title": "Under Pressure", "artist": "Queen" }
]
JSON
```

It prints JSON: `storefront` (the user's country, whose catalog was searched), `songCount`, `matchedCount`, and `results` in the order given. Each result has the `title` and `artist` you asked for, then:

- `match`: `{ id, title, artist, album, releaseDate }` as the catalog spells them, or `null` when it has nothing. `id` is what a saved playlist lists.
- `isArtistMatch`: whether the match is by the artist you asked for.
- `alternatives`: up to three other results of the same search, in the same shape.
- `problem`: only when that one song could not be looked up (Apple's answer, in words). Search it again once before calling it missing.

A song with no match is often a spelling or a storefront matter: try once more with the title as released (no "feat.", no parentheses), then offer the user a replacement.

## Save

Give the playlist as JSON on standard input, with the ids from the search in listening order:

```bash
node ${CLAUDE_SKILL_DIR}/scripts/save.mjs <<'JSON'
{
  "name": "Sunday, slowly",
  "description": "Twenty quiet songs for a slow morning.",
  "trackIds": ["1440818839", "1440650711"]
}
JSON
```

`name` is at most 100 characters; `description` is optional, one plain sentence. It prints `{ name, trackCount, folder, playlistId, isFolderCreated }`. Leave songs without a match out of `trackIds`, and tell the user which ones were left out.

## When a script fails

Every script says what is wrong in plain words on standard error and exits with 1. Relay it and do what it asks:

- **"Mezcla is not set up yet"**: the script has just created `~/.config/mezcla/config.jsonc` and `~/.config/mezcla/private-key.p8`. The user pastes their Team ID and Key ID into the first (its comments say where to find them) and their `.p8` key into the second, then you go on. An Apple Developer Program membership and a key with MusicKit enabled are needed.
- **"is not filled in yet" / "is still empty" / "is not a .p8 private key"**: the same files; say which one and what.
- **"There is no Apple Music sign-in" / "no longer accepts the stored sign-in"**: the user has to sign in. Tell them to run this in their own terminal, since it opens Safari and waits for them, then to click "Connect Apple Music" on the page:

  ```bash
  node ${CLAUDE_SKILL_DIR}/scripts/connect.mjs
  ```

  A sign-in lasts until Apple ends it; Apple does not say how long that is. Nothing else needs redoing: search again once they are back.
- **Anything else**: `node ${CLAUDE_SKILL_DIR}/scripts/check.mjs` reports, with no secret in its output, whether Apple accepts the key and the sign-in. Show the user its lines.
