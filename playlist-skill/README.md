# Mezcla playlist skill

A Claude Code skill: Claude picks and revises the songs in conversation, and four small scripts look them up in Apple Music's catalog and save the playlist into a `mezcla` folder of your library. There is no server. Your Apple key and your Apple Music sign-in stay on your machine and go to Apple only (`docs/decisions/0004-the-playlist-skill-runs-on-the-users-machine-with-their-own-apple-key.md`).

## What you need

- Node 20 or later. Nothing to install.
- macOS with Safari, for the one-time sign-in.
- An Apple Music subscription.
- Your own Apple Developer Program membership, with a key that has Media Services (MusicKit) enabled: its Team ID, its Key ID and its `.p8` file.

## Install

As a plugin, from this repository:

```
/plugin marketplace add juliogarciag/mezcla
/plugin install mezcla@mezcla
```

Or straight from a checkout, as a personal skill:

```
ln -s "$PWD/playlist-skill/skills/playlist" ~/.claude/skills/playlist
```

## Set up, once

```
node playlist-skill/skills/playlist/scripts/connect.mjs
```

The first run creates `~/.config/mezcla/config.jsonc` and `~/.config/mezcla/private-key.p8`, both readable by you only. Paste your Team ID and Key ID into the first (its comments say where to find them) and the contents of your `.p8` into the second. Run it again: Safari opens a page on `localhost`, you click "Connect Apple Music" and sign in, and the sign-in is stored in `~/.config/mezcla/user-token.json`.

`node playlist-skill/skills/playlist/scripts/check.mjs` says whether Apple accepts the key and the sign-in. Its output holds no secret.

## Use

Ask Claude Code for a playlist ("make me a playlist for a slow Sunday"), or type `/mezcla:playlist` (`/playlist` as a personal skill). It proposes a list, matches it in the catalog, shows what was not found, revises with you, and saves when you say yes.

## The scripts

| Script | What it does |
| --- | --- |
| `connect.mjs` | The one-time sign-in. `--port <n>` (8791), `--no-open`. |
| `check.mjs` | Whether Apple accepts the key and the sign-in. It changes nothing at Apple. |
| `search.mjs` | Songs as JSON on standard input, catalog matches as JSON out. `--alternatives` lists other results for every song. |
| `save.mjs` | A name and catalog ids as JSON on standard input, a playlist in the `mezcla` folder. |

`MEZCLA_CONFIG_DIR` moves `~/.config/mezcla` somewhere else.
