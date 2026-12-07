# Mezcla

A Claude Code skill that builds a playlist with you in a conversation and saves it to Apple Music. It allows you to listen to the songs' previews, and choose whatever songs you want.

You have to get an Apple Developer Program membership, or ask someone for one.

## What you need

- [Claude Code](https://claude.com/claude-code).
- Node 20 or later. The skill installs nothing.
- macOS with Safari, for the one-time sign-in and, outside the Claude desktop app and unless you choose another browser, for the page songs are listened to on.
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

## Set up

Apple lets a program use Apple Music only with a developer key, and the skill has none of its own: it uses yours. Setting up is three steps: getting a key from Apple, giving it to the skill, and signing in to your Apple Music account. You do them once.

### 1. Get a key from Apple

This needs an [Apple Developer Program](https://developer.apple.com/programs/) membership, which is paid by the year. Signed in at [developer.apple.com/account](https://developer.apple.com/account), find or make three things:

- **Your Team ID**, which says whose membership it is: 10 capitals and digits, under "Membership details".
- **A key with "Media Services (MusicKit)" enabled**, which is what lets a program talk to Apple Music. Create one under "Certificates, IDs & Profiles" > "Keys". Apple gives you a file named `AuthKey_<Key ID>.p8` to download, and lets you download it only once: keep it somewhere safe.
- **The Key ID** of that key: 10 capitals and digits, shown next to the key and in the file's name.

### 2. Give the key to the skill

Ask Claude Code for a playlist. The first time, it proposes a list, cannot look the songs up yet, and tells you it created two files that only you can read:

- `~/.config/mezcla/config.jsonc`: open it in a text editor and paste your Team ID and your Key ID where it says to. Its comments repeat where to find them.
- `~/.config/mezcla/private-key.p8`: an empty file. Open the `.p8` file you downloaded in a text editor and paste all of it here, the `BEGIN` and `END` lines included.

Tell Claude when both are filled in.

### 3. Sign in to Apple Music

The key says which developer is asking; the sign-in says whose library the playlist goes into. Claude gives you a command to run in your own terminal. Safari opens a page on `localhost`: click "Connect Apple Music" and sign in with the Apple Account that has your Apple Music subscription. The sign-in is stored in `~/.config/mezcla/user-token.json`, and Claude can now look songs up and save the playlist.

A sign-in lasts until Apple ends it, and Apple does not say how long that is. When Apple refuses the stored sign-in, the skill says so and gives you the command again.

### What Claude sees of this

The skill tells Claude never to read those three files; only the scripts do. That is an instruction, not a lock: the files are yours and Claude Code runs as you.

With a checkout of this repository you can do steps 2 and 3 before the first session by running `node playlist-skill/skills/playlist/scripts/connect.mjs` twice: the first run creates the two files, the second opens the sign-in.

## Update

The plugin has no version number: its version is the commit it was installed at, so every change merged here is a new version. To get the latest:

```
claude plugin marketplace update mezcla
claude plugin update mezcla@mezcla
```

The first command fetches this repository's marketplace file as it is now, the second installs the plugin it lists. Run both: Claude Code's documentation says the second fetches the file by itself, but with Claude Code 2.1.337 it did not, and said there was nothing new until the first had run. Then start a new Claude Code session, or type `/reload-plugins` in the one that is open. When there is nothing new, the second command says the plugin is already at the latest version, and names a commit.

Claude Code does not update this plugin by itself unless you turn that on: in a session, `/plugin`, the Marketplaces tab, `mezcla`, auto-update.

An install made as a personal skill is the checkout itself: `git pull` in it.

## Use

Ask Claude Code for a playlist ("make me a playlist for a slow Sunday"), or type `/mezcla:playlist` (`/playlist` when installed as a personal skill). It proposes a list and as many honorable mentions, songs that nearly made it, matches both in the catalog, shows what was not found or is not the song asked for, revises with you, and saves when you say yes.

A playlist that is saved can still get more songs: ask for one more, in the same conversation or in a later one by the playlist's name, and Claude matches it and adds it when you say yes. Songs are added at the end, because that is all Apple's API does: drag a song into place, or remove one, in the Music app. Only a playlist in the `mezcla` folder is added to, and a song the playlist already holds is not added again.

To hear the list before it is saved, Claude puts it on a preview page once the list is matched, gives you its address and asks once whether to open it for you: one card a song, with its cover, title, artist and album, and a link to it in Apple Music. The cover is the play button for Apple's clip of the song, about 30 seconds: it pauses and resumes, shows how far the clip has played on a bar that can be dragged to another point, and stops whichever other clip was playing. Songs with no match or no clip say so on their card. Say in the conversation what to change, and the page that is open changes in place: no new tab, no reload, and a clip that is playing goes on when its song is still in the list.

Each card also has a Swap button. It opens a dialog with the song going out pinned at the top, the song coming in beside it, and the honorable mentions below, each with its clip to play. Choose a mention and confirm on the button that names both songs: the mention takes that place in the playlist, its card says which song it replaced, and the song that went out joins the mentions, from where it can be brought back the same way. A swap made on the page counts without your saying anything: Claude reads the list back from the page before it revises and before it saves, and tells you which songs you swapped in before the save. Swaps live in the page's server: if it has stopped before Claude read them (30 minutes with no change), Claude says they are lost and asks before saving.

The page is served from your own machine. For each playlist, a script starts a small server in the background on the first free port from 8792 (`http://localhost:8792/`, then 8793, up to 8801), so two sessions building two playlists at once each have a page of their own, and neither reads or changes the other's. A server listens on loopback only, takes a list only from a program that proves it holds a key the skill made for that server and keeps in a file only you can read, takes a swap from no page but its own, holds none of your Apple keys, and stops by itself 30 minutes after the last list or swap. Swaps made on the page go with it: Claude tells you so and asks before it starts a page again. Starting it and sending it lists is pre-approved, like the search, so Claude does both without asking; no browser is opened until you say yes. The page loads nothing but Apple's clips and covers. It sends its server one thing, a swap, as three numbers: which list it shows, which song, which mention. It cannot send a song, a text or an address.

After your yes, in the Claude desktop app Claude opens the page in the app's own browser pane, next to the conversation. In a terminal session the script opens it in Safari, because Apple's clips do not play in every browser; to have it open in your default browser instead, add `"previewBrowser": "default"` to `~/.config/mezcla/config.jsonc`. When a clip does not play, its card says whether the browser cannot play Apple's clips or the clip did not load. Apple does not say how long a clip's address keeps working, so a list picked up another day is matched again.

Saving a playlist and adding to one are the two steps that change your library, and the skill pre-approves neither, so Claude Code asks you before each runs, unless your own permission settings already allow it.

## The scripts

They are in `playlist-skill/skills/playlist/scripts/`, plain `.mjs` that Node runs as they are.

| Script | What it does |
| --- | --- |
| `connect.mjs` | The one-time sign-in. `--port <n>` (8791), `--no-open`. |
| `check.mjs` | Whether Apple accepts the key and the sign-in. It changes nothing at Apple, and its output holds no secret. |
| `search.mjs` | Songs as JSON on standard input, catalog matches as JSON out. `--alternatives` lists other results for every song. |
| `preview.mjs` | A name, the matched songs and the honorable mentions as JSON on standard input, shown on the page to listen to them on. With no `--page` it starts a server for that playlist and prints its `page` (such as `8792-3fa9c1d2`); with `--page <page>` it sends the list to that playlist's server. It opens the page when none is open. `--no-open` opens nothing, `--state --page <page>` prints the list as that page shows it, with the swaps made there, `--stop --page <page>` stops that server and no other, `--port <n>` (8792; 0 for any free port, or 1024 to 65535, not 8791) and `--idle-seconds <n>` (1800 at most) change where a new server listens and how long it waits. It asks Apple nothing and reads neither the key nor the sign-in. |
| `preview-server.mjs` | A page's server, as a process of its own, one a playlist. `preview.mjs` starts it; it is not run by hand. |
| `save.mjs` | A name and catalog ids as JSON on standard input, a playlist in the `mezcla` folder. |
| `add.mjs` | A playlist of the `mezcla` folder, by the id `save.mjs` printed or by its name, and catalog ids as JSON on standard input, added at its end. A song it already holds is left out. |

`MEZCLA_CONFIG_DIR` moves `~/.config/mezcla` somewhere else.

## Working on it

The repository's tooling needs Node 24 or later and pnpm.

```
pnpm install
pnpm check
```

`AGENTS.md` has how the repository is laid out and the rules a change is held to; `docs/decisions/` has why the skill is built the way it is.
