# Mezcla

A Claude Code skill that builds a playlist with you in conversation and saves it to Apple Music. Claude picks and revises the songs; five small scripts look them up in Apple Music's catalog, let you listen to them before anything is saved, and save the playlist into a `mezcla` folder of your library. There is no server and nothing to deploy: your Apple key and your Apple Music sign-in stay on your machine and go to Apple only.

## What you need

- [Claude Code](https://claude.com/claude-code).
- Node 20 or later. The skill installs nothing.
- macOS with Safari, for the one-time sign-in.
- An Apple Music subscription, with Sync Library turned on.
- Your own Apple Developer Program membership, with a key that has Media Services (MusicKit) enabled: its Team ID, its Key ID and its `.p8` file.

## Install

From GitHub, as a plugin:

```
claude plugin marketplace add juliogarciag/mezcla
claude plugin install mezcla@mezcla
```

The same from inside a Claude Code session:

```
/plugin marketplace add juliogarciag/mezcla
/plugin install mezcla@mezcla
```

Or from a checkout of this repository, as a personal skill. From the checkout's root:

```
mkdir -p ~/.claude/skills
ln -s "$PWD/playlist-skill/skills/playlist" ~/.claude/skills/playlist
```

## Set up, once

Ask Claude Code for a playlist. The first time, it proposes a list, fails to look it up, and tells you what is missing:

1. It creates `~/.config/mezcla/config.jsonc` and `~/.config/mezcla/private-key.p8`, both readable by you only. Paste your Team ID and Key ID into the first (its comments say where to find them) and the contents of your `.p8` file into the second.
2. It gives you a `node .../connect.mjs` command to run in your own terminal. Safari opens a page on `localhost`; click "Connect Apple Music" and sign in. The sign-in is stored in `~/.config/mezcla/user-token.json`.

The skill tells Claude never to read those three files; only the scripts do. That is an instruction, not a lock: the files are yours and Claude Code runs as you. With a checkout you can run both steps yourself before the first session: `node playlist-skill/skills/playlist/scripts/connect.mjs`, twice.

A sign-in lasts until Apple ends it, and Apple does not say how long that is. When Apple refuses the stored sign-in, the skill says so and gives you the `connect.mjs` command again.

## Use

Ask Claude Code for a playlist ("make me a playlist for a slow Sunday"), or type `/mezcla:playlist` (`/playlist` when installed as a personal skill). It proposes a list, matches it in the catalog, shows what was not found or is not the song asked for, revises with you, and saves when you say yes.

To hear the list before it is saved, every matched song comes with a link to Apple's clip of it, about 30 seconds, and Claude offers a preview page: one HTML file, written to a temporary folder and opened in your default browser, with each song's cover, a player for its clip and a link to it in Apple Music. Songs with no match or no clip are listed as such. Say in the conversation what to change, and the page is written again for the revised list. Writing and opening the page is pre-approved, like the search: after your first yes, Claude opens it again on each revision without asking. The page holds none of your keys, loads nothing but Apple's clips and covers, and sends nothing back. A page is for the session: Apple does not say how long a clip's address keeps working.

The save is the one step the skill does not pre-approve, so Claude Code asks you before it runs, unless your own permission settings already allow it.

## The scripts

They are in `playlist-skill/skills/playlist/scripts/`, plain `.mjs` that Node runs as they are.

| Script | What it does |
| --- | --- |
| `connect.mjs` | The one-time sign-in. `--port <n>` (8791), `--no-open`. |
| `check.mjs` | Whether Apple accepts the key and the sign-in. It changes nothing at Apple, and its output holds no secret. |
| `search.mjs` | Songs as JSON on standard input, catalog matches as JSON out. `--alternatives` lists other results for every song. |
| `preview.mjs` | A name and the matched songs as JSON on standard input, a page to listen to them on, opened in the default browser. `--no-open` only writes it. It reads no config and asks Apple nothing. |
| `save.mjs` | A name and catalog ids as JSON on standard input, a playlist in the `mezcla` folder. |

`MEZCLA_CONFIG_DIR` moves `~/.config/mezcla` somewhere else.

## Working on it

The repository's tooling needs Node 24 or later and pnpm.

```
pnpm install
pnpm check
```

`AGENTS.md` has how the repository is laid out and the rules a change is held to; `docs/decisions/` has why the skill is built the way it is.
