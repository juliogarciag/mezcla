# 4. The playlist skill runs on the user's machine, with their own Apple key

Status: accepted (2026-12-04, ticket #11)

## Context

The web builder of ADR 3 turned out to be the wrong shape for its owner: it spends Anthropic money for a toy, it fixes the model, the list cannot be discussed without building more interface, and Apple's sign-in failed in the owner's daily browser. What the owner wanted was to talk a playlist through with Claude Code and have it land in Apple Music.

Decided with the owner before this ticket: a Claude Code skill, built as if for the owner alone; no server, invites, database or deploy; the Apple key is the user's own; and no proxy, because a user's Music User Token must never pass through anything the owner runs. The web app under `app/` stays as it is; whether it goes is a later decision.

Nothing in the project had ever run against real Apple (ADR 3 was verified on stubs). Three things were proven first, by the owner, with their own key and Apple ID, before the rest was built:

- Apple's sign-in completes on a page served from `http://localhost` in Safari.
- The Music User Token that page gets works on Apple's API from a script, with a developer token signed separately: the catalog, the library and the library's folders all answered.
- Apple states no lifetime for a Music User Token, and the token is opaque (246 characters, not a JWT). Reports range from days to months.

## Decision

- **The skill is a folder of its own, `playlist-skill/`, shaped as a Claude Code plugin.** `skills/playlist/SKILL.md` tells Claude how to run a session; `skills/playlist/scripts/` holds what talks to Apple. `.claude-plugin/marketplace.json` at the repository's root lists it, so it installs from this repository. It shares nothing with `app/` at run time and imports nothing from it: the signing and the Apple calls of ADR 3 were copied and cut down, because a skill is installed without the app.
- **The scripts are plain `.mjs` that Node runs as they are**, with no dependency and no build: a skill is copied into a cache and run there. They are typed with JSDoc, tested with the repository's Vitest and held to its lint.
- **Claude picks the songs; the scripts only talk to Apple.** There is no Anthropic call in the skill. `search.mjs` takes titles and artists and answers what the catalog has, with alternatives, so a wrong version is settled in conversation. `save.mjs` takes a name and catalog ids.
- **The user's Apple key lives in `~/.config/mezcla/`, outside any repository**: `config.jsonc` (Team ID, Key ID) and `private-key.p8`. A script that finds no config creates both, readable by the user only, with the instructions as comments, so setting up is pasting three values. `privateKeyPath` points elsewhere for a key kept elsewhere. `MEZCLA_CONFIG_DIR` moves the folder, which is how tests and dry runs stay away from the real one.
- **A developer token is signed for each run and stored nowhere.** ES256 with WebCrypto, one hour, no `origin` claim: a script sends no `Origin` header, and the token never leaves the machine but to Apple and to the local sign-in page.
- **The sign-in is a page on `http://localhost:8791`, opened in Safari, served by `connect.mjs` for as long as the sign-in takes.** The server listens on the loopback address only. The page runs Apple's MusicKit script for one thing, `authorize()`, and posts the Music User Token back to the server that served it. The server takes a token only from its own origin (`Origin` and `Host` are checked) and only with a random value it put in the page, so no other site and no other page can hand it one. The port is fixed so the browser sees the same site each time.
- **The page is served without a `Referrer-Policy`.** With `no-referrer`, the owner's sign-in ended in `AUTHORIZATION_ERROR / Unauthorized` although Apple accepted the developer token; without it, it worked. Apple's sign-in window appears to need the opener's origin as its referrer to hand the token back. A test holds the header absent.
- **The page has no content security policy.** What MusicKit reaches for during a real sign-in is Apple's to change, and a refusal there fails the one thing the page is for. The page holds no input but the two values the server writes into it.
- **The Music User Token is stored in `~/.config/mezcla/user-token.json`, mode 600, with the time it was given.** The ticket preferred the keychain. A file was chosen because any process of the user can read a keychain item made by the `security` tool as easily as a file of theirs, so the keychain would add a platform dependency and an untestable path without keeping anyone out. The time is stored because Apple gives no end date: `check.mjs` reports the sign-in's age, which is the only measure of how long one lasts.
- **The token leaves the machine in one module, `lib/apple-music-api.mjs`, for `api.music.apple.com` only.** It refuses any other origin, whatever address a caller built; a `next` page is followed only when it is a path under `/v1/me/library/`.
- **No script prints a secret.** Messages name files and fields, never what they hold. Apple's error text is passed on; it holds no token. `check.mjs` is written to be pasted anywhere.
- **Playlists go into one library folder, `mezcla`**, found by listing `GET /v1/me/library/playlist-folders` (which Apple's reference does not describe, and which answered the owner's library) and created when missing. `save.mjs` creates a new playlist on every run; the skill's instructions say to run it once, on a yes.
- **The skill's instructions forbid Claude to read `~/.config/mezcla/`.** That is an instruction, not an enforcement: the files are the user's and Claude Code runs as the user.

## Consequences

- The owner runs nothing for anyone. A second person needs their own Apple Developer membership and key; sharing a key is the owner's problem, later, and a proxy stays ruled out.
- The skill works on macOS with Safari. `connect.mjs --no-open` prints the address for another browser, which nobody has tried.
- When Apple ends a sign-in, the scripts say to run `connect.mjs` again. How often that is, nobody knows yet.
- Two copies of the developer-token signing and of the Apple calls exist, in `app/` and in the skill. If the web app is removed, the skill's are the ones that have run against real Apple.
- `AGENTS.md`'s process is written for the web app. For the skill there is no dev server to leave running and no debug handle: its proof is the tests on a stubbed Apple and a throwaway key, plus what the owner runs against real Apple, since no agent may hold the key.
