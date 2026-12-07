**The project**

Mezcla is a Claude Code skill that builds a playlist in conversation and saves it to Apple Music. Claude Code picks and revises the songs; local scripts sign in to Apple Music, search the catalog, serve a page to listen to the matches on and swap a song for an honorable mention on, and save the playlist, with the user's own Apple key and no hosted server (`docs/decisions/0004-the-playlist-skill-runs-on-the-users-machine-with-their-own-apple-key.md`). The repository is the skill (`playlist-skill/`, a Claude Code plugin), the marketplace file that lets it install from GitHub, and the tooling that tests and lints it.

Mezcla began as a web app on a Cloudflare Worker. It was removed once the skill replaced it (`docs/decisions/0005-the-web-app-is-removed-and-the-repository-is-the-skill.md`); ADRs 1 to 3 describe it and are kept as history.

This file describes the structure the repository has and is growing into. Correct it in the same PR whenever what you build differs from what it says.

**Development process**

- Repository: https://github.com/juliogarciag/mezcla. Tickets live as Github issues; add every new ticket as a new issue. You can create tickets on your own.
- The session where a request arrives never does the work itself. It creates the ticket, gives it a short title (`ticketTitle`, and `ticketKebabTitle` in kebab case), starts a new agent session named `[ticketNumber] - {ticketTitle}`, and stays in the conversation with the human.
- The new session takes over the ticket: it assigns the ticket to itself and does everything below.
  - Size the ticket first. State Small, Medium or Large with a one-line reason, then proceed; nobody has to confirm. A `size:S`, `size:M` or `size:L` label overrides it. When a ticket fits no tier, pick the next one up.
    - Small: docs, or config that changes nothing a user types or runs. 1 independent review. Verified by running the change once.
    - Medium: an ordinary change built from the pieces that exist: what a script does with what it is given, logic under `scripts/lib/` that reaches Apple only through `requestAppleMusic` (the matching in `catalog-search.mjs`, the folder and playlist calls in `library.mjs`), how the preview page looks (`page/preview.html` and `page/preview.css`), how `SKILL.md` has Claude run a session. 2 independent reviews.
    - Large: a change to what every session stands on: where a secret is read, stored or sent (`config.mjs`, `developer-token.mjs`, `user-token.mjs`, `apple-music-api.mjs`, `script.mjs`, `sign-in-check.mjs`, `connect.mjs`), any new `fetch` or new read of the config folder, the sign-in server and its page, the preview server, how it is started and found and who may send it a list or a swap (`loopback.mjs`, `preview-server.mjs`, `preview-session.mjs`, `preview-record.mjs`), what a swap may change (`preview-list.mjs`), which addresses pass as Apple's (`apple-url.mjs`), how the preview page writes text and what it sends (`page/preview.js`) and what its content security policy allows, the `allowed-tools` line of `SKILL.md`, a first dependency or build step for the skill, a new external service, the two manifests under `.claude-plugin/` folders, or anything that needs an ADR. 3 independent reviews and an ADR. A change that fits two tiers is the larger one.
    - A security pass is added to any tier when the change adds a dependency, reads anything from outside the skill (a file, an environment variable, standard input, the network) or changes what `SKILL.md` pre-approves.
  - Review rounds are capped: apply must-fix findings and re-review once. If the second round still finds a must-fix, fix it and say so in the PR; there is no third round. Should-fix findings go into one unreviewed follow-up commit or into a ticket.
  - A ticket whose result is only findings reports them in its final message and proposes tickets. It gets no worktree, branch or PR.
  - Work in a git worktree named `{ticketNumber}-{ticketKebabTitle}` with a branch of the same name, cut from `origin/main` after a fetch. A ticket that needs an unmerged ticket's code merges that branch into its own (never a rebase).
  - Every PR's base is `main`, and tickets aim for one PR each. The PR body is `.github/pull_request_template.md` filled in, leading with a plain summary of what changed and why.
  - When the PR is ready, the result is ready to try without being asked: the final message gives the command that loads the skill from the worktree (`claude --plugin-dir <worktree>/playlist-skill`), for the human to run the skill with, and the proof.
  - Once a human has approved the PR, you merge it.

**Done means verified, with proof**

- The work is done only when it has been verified in its entirety from the perspective of its highest-level user: someone who installs the plugin and asks Claude Code for a playlist. Passing unit tests is not that.
- Two things no agent can do, and the owner does: read or use the Apple key and sign-in in `~/.config/mezcla/`, and so run any step that reaches real Apple. An agent verifies with the tests (a stubbed Apple, a key generated on the spot), by running the scripts as dry runs against a temporary `MEZCLA_CONFIG_DIR`, and by loading the plugin (`claude plugin validate`, and `claude --plugin-dir playlist-skill` to see the skill listed). In a session with the skill loaded, `search.mjs` and `check.mjs` are pre-approved and read the real config folder, and `preview.mjs` is pre-approved, starts a server that goes on in the background and opens a browser: an agent never runs the skill there, only with `MEZCLA_CONFIG_DIR` and `TMPDIR` set to temporary folders, and `preview.mjs` with `--no-open --port 0` and a `--stop --page <page>` at the end for every page it started. A preview server it did not start is the owner's session's: an agent never reads, sends to or stops one. The PR says what the owner still has to run against real Apple, and what they ran.
- Decide what you will verify before you build, and write it in the ticket as a checklist.
- Verification scripts and their output are working files, not part of the change. Keep them out of the PR: write them in `.scratch/{ticketNumber}-{ticketKebabTitle}/` inside the worktree (gitignored).
- Proof is what a reviewer looks at: the commands that were run and their output, a script's pass/fail lines, and, when the sign-in page changed, the owner's screenshot of it. Push it to a branch named `proof/{ticketNumber}-{ticketKebabTitle}` that is never merged, and link it from the PR by commit SHA. No proof holds a secret.
- A check that should keep holding after this ticket becomes a real test in the suite. Everything else is thrown away with the scratch folder.
- Never assert on wall-clock timing: it fails on a loaded machine and says nothing about the product. Anything timing-sensitive is tested with time under the test's control.
- The final message lists every verification that was run with its result, where the proof is, and what was not verified. Do not claim a check you did not run.

**Stack**

- The skill's scripts are plain `.mjs` with no dependency and no build: Node (20 or later) runs an installed copy as it is. Their shapes are written in JSDoc, which nothing type-checks (`checkJs` is off); the tests, in TypeScript, see the types they import.
- Around them, for development only: pnpm, Vitest for tests, TypeScript (strict) for the tests, ESLint, Prettier and knip. One package: the root `package.json` holds every development dependency and script, and Node 24 or later runs them.
- Apple Music is reached with `fetch`; the developer token is signed with WebCrypto, no JWT library. Apple's MusicKit script is loaded from Apple by the sign-in page, for the sign-in only.
- Claude is the Claude Code session the skill runs in. The skill calls no model.
- Look for a platform feature of Node before hand-writing infrastructure, and before proposing a dependency: the skill has none, and a first one is a Large ticket.

**Repository layout**

```
playlist-skill/                 The skill, a Claude Code plugin. `.claude-plugin/plugin.json` names it `mezcla`
                                and gives it no version. `manifests.test.ts` holds both manifests to that.
playlist-skill/skills/playlist/ `SKILL.md`: how Claude runs a playlist session, and which scripts are pre-approved.
  scripts/                      `connect.mjs`, `check.mjs`, `search.mjs`, `preview.mjs`, `save.mjs` and `add.mjs`: what a
                                session and the user run. `preview-server.mjs` is the preview page's server as
                                a process of its own, which `preview.mjs` starts, one a playlist. Each is thin over `scripts/lib/`.
  scripts/lib/                  Everything the scripts do. `config.mjs` (the config folder), `developer-token.mjs`
                                (signing), `user-token.mjs` (the stored sign-in), `apple-music-api.mjs` (the only
                                module the Music User Token leaves the machine from), `catalog-search.mjs`, `library.mjs`,
                                `connect-server.mjs`, `sign-in-check.mjs`, `apple-url.mjs` (which addresses pass as
                                Apple's), `loopback.mjs` (what the two local servers share), `preview-list.mjs`
                                (the list a page shows and its mentions, checked, and which is where after
                                a swap), `preview-server.mjs` (the page's server),
                                `preview-record.mjs` (where each server is, the key a request proves and the
                                id a session names it by), `preview-session.mjs` (starting one for a
                                playlist, finding it again and stopping it), `script.mjs` (what
                                the scripts share).
                                `apple-stub.ts` answers for Apple in tests.
  scripts/page/                 The two pages, served as they are: the sign-in page (`connect.*`) and the
                                preview page (`preview.*`), whose script draws the cards, plays the clips and
                                has the dialog that swaps a song for a mention.
.claude-plugin/marketplace.json Lists the plugin (`mezcla`, source `./playlist-skill`), so it installs from GitHub
                                as `mezcla@mezcla`.
README.md                       The skill's front page: what it needs, how to install, update, set up and use it.
                                `playlist-skill/README.md` only points to it.
docs/decisions/                 Architecture decision records.
eslint.config.js                The naming and condition rules below, as lint.
knip.jsonc, tsconfig.json, vitest.config.ts, .github/workflows/ci.yml
                                What `pnpm check` and CI run.
```

**The skill's rules (non-negotiable)**

ADR 4 has the reasons, ADRs 6, 7, 9 and 10 those of the preview page, ADR 8 those of the version, and ADR 11 those of adding to a saved playlist. Each rule ends by naming what enforces it.

- The scripts are plain `.mjs` with no dependency and no build, so Node runs an installed copy as it is. A script imports Node's own modules and files under `playlist-skill/`, nothing else; a test adds Vitest (reviews check).
- No agent reads, prints, copies or looks for what is in `~/.config/mezcla/`: the user's Apple key (`config.jsonc`, `private-key.p8`) and their Apple Music sign-in (`user-token.json`). The user fills in the config and runs every step that reaches real Apple. Tests work in a temporary folder (passed to the functions, or as `MEZCLA_CONFIG_DIR` to a script they run, as a dry run does), sign with a key generated on the spot and answer for Apple with `scripts/lib/apple-stub.ts`: no test reaches Apple (reviews check).
- The Music User Token leaves the machine in `scripts/lib/apple-music-api.mjs` only, for `api.music.apple.com` only, on a request that follows no redirect; the developer token goes there and to the local sign-in page. Neither is stored in the repository, and the developer token is stored nowhere (`scripts/lib/apple-music-api.test.ts`, `scripts/lib/catalog-search.test.ts`, `scripts/lib/library.test.ts`).
- No script writes a secret to its output: not the key, not a token, not the Team ID or the Key ID. A message names the file and the field (`scripts/lib/config.test.ts`, `scripts/lib/developer-token.test.ts`, `scripts/lib/sign-in-check.test.ts`, `scripts/lib/library.test.ts`; reviews check).
- `search.mjs` says of every match whether its title and its artist are the ones asked for, and `SKILL.md` has Claude raise each one that is not: a wrong song is never saved unseen (`scripts/lib/catalog-search.test.ts`; reviews check `SKILL.md`).
- `save.mjs` and `add.mjs` are the only scripts that change the user's library, and `SKILL.md` pre-approves neither. `save.mjs` creates a playlist in the `mezcla` folder. `add.mjs` adds songs to the end of a playlist that is among that folder's playlists when it runs, and to no other; it reads the folder and the playlist's songs before it writes, sends no song the playlist already holds, and adds nothing when it could not read either whole or when Apple says the playlist cannot be changed. What it prints of the library, a playlist's name, is cut, quoted and without control characters. No script removes, moves or renames anything in the library (`scripts/lib/library.test.ts`; reviews check `SKILL.md`; ADR 11).
- `SKILL.md` has Claude add only after a clear yes, only ids a search of the conversation printed, with a match that is not the song asked for raised first, and never again on its own after an add that failed (reviews check `SKILL.md`).
- `search.mjs`, `preview.mjs`, `save.mjs` and `add.mjs` take their input on standard input only, and no script opens a path from its command line: the scripts read the config folder, the key file the config names, the skill's own two pages and the preview servers' records, each found by a port that was checked to be one (`scripts/scripts.test.ts` for a path given to `search.mjs`, to `add.mjs`, to `preview.mjs` and to `preview-server.mjs`, which takes nothing on its command line; reviews check the rest).
- An address from Apple's catalog is handed on, as a link in the conversation or as an image, a clip and a link in the preview page, only when `apple-url.mjs` lets it through: `https`, no port and no credentials, on the hosts Apple serves that kind from (a clip, a cover, a song's page), with what could end a link early written as escapes. `search.mjs` checks what Apple gives, `preview.mjs` checks again what it is given, and the preview server checks once more what it is sent (`scripts/lib/apple-url.test.ts`, `scripts/lib/catalog-search.test.ts`, `scripts/lib/preview-list.test.ts`, `scripts/lib/preview-server.test.ts`).
- A preview server listens on both loopback addresses and nowhere else, and answers only for its own host name. It gives the page, its style and its script to whoever asks on this machine, and the stream of lists to its own page and to no page of another site. It takes a list, its state, the list read back or a stop only from a request that proves it holds the key `preview.mjs` made for it and has no `Origin` header: no page has the key, the page's own included. The key itself is never sent: a request carries a number made for it and a keyed hash of its route and that number, the answer a keyed hash of the number and of what it says, and `preview.mjs` believes no answer without one and sends a list only to a server that has just proven the key, so another program that came to listen on the port gets no key and no list and is believed in nothing. Each server has a key of its own, which proves nothing to another. The key is in that server's record and nowhere else: never on a command line, never printed, never in the page, never on the wire (`scripts/lib/preview-server.test.ts`, `scripts/lib/preview-session.test.ts`, `scripts/scripts.test.ts`).
- The preview page sends its server one thing, a swap: the revision of the list it shows, a position in the playlist and a position among the honorable mentions, and the server reads nothing else of it. A swap only has two songs the script sent and checked change places: it can bring no song, text or address, and it is made only on the list the page showed. The server takes it from no page but its own (a program on the machine that is no browser can pass for that page; ADR 9 says what it gains): its own host name, its own `Origin` (a request with none is refused), `same-origin` when the browser says which site, and a ticket that is not the key, is the server's alone and reaches a page on its stream only, never in the three files. A mention is checked as a song is, has a match with an id, and is not already in the list. A list that would undo a swap its sender has not read is refused: once songs were swapped, a list has to name the revision `preview.mjs --state` printed (`scripts/lib/preview-list.test.ts`, `scripts/lib/preview-server.test.ts`, `scripts/page/preview.test.ts`; ADR 9).
- `SKILL.md` has Claude, for as long as the page's server holds its list (it stops the server when the user wants no page), read `preview.mjs --state --page <page>` before it revises and before it saves, name the songs the user swapped in before the save, raise again a swapped-in song whose match it had raised, and save no id that no search of the conversation printed; when the server is gone it says the swaps are lost and asks, and starts a new page only then. It passes the `page` its first list printed on every later run, guesses none, and never reads, changes or stops a page its own run did not print (reviews check `SKILL.md`; ADRs 9 and 10).
- `SKILL.md` has Claude send every list with `--no-open` and open no browser, pane or Safari, until the user has said yes in that session; the script itself still opens a page when run without `--no-open` (reviews check `SKILL.md`; ADR 7).
- The record of where a preview server is, one file a port, lives in a folder of its own under the system's temporary folder, both readable by the user only, never inside the config folder or the skill's folder by whatever link either is reached, and never in a folder that is somebody else's, a link, or readable by others. A record's file is named by its port and by nothing a command line gave as text (`scripts/lib/preview-record.test.ts`).
- Each playlist has a preview server of its own. A list sent with no `--page` starts one on the first free port of ten (8792 to 8801, never the sign-in's), whatever other servers run, and prints its `page`: the port and the server's id. A list, a state and a stop that name a `page` reach the server the record of that port vouches for, only when the record has that id and the server proves the record's key; when that server is gone, or another has taken its port, nothing is sent, nothing is started and the script says so. `--state` and `--stop` without `--page` are refused: no run reads or stops a server it does not name, and none stops them all. With the ten ports taken the next list fails in words; `--port` names other ports, nothing counts the servers, and `SKILL.md` has Claude ask the user before it passes `--port`. Each server stops by itself when no list and no swap has come for 30 minutes (`scripts/lib/preview-session.test.ts`, `scripts/lib/preview-record.test.ts`, `scripts/lib/preview-server.test.ts`, `scripts/scripts.test.ts`; ADR 10).
- `preview.mjs` takes `--no-open`, `--page <page>` (a port and eight characters, as a run printed them, and never a path), `--state` (the list as the page shows it, printed without addresses), `--stop`, `--port <n>` (0 for any free port, or 1024 to 65535 and not the sign-in's) and `--idle-seconds <n>` (30 minutes at most) and nothing else on its command line; `--state` and `--stop` each go with `--page` and nothing else, and `--port` and `--idle-seconds` never with `--page`. It reads nothing from its environment but the two folders (`MEZCLA_CONFIG_DIR`, the temporary folder): not Claude Code's session id. It makes no request but to its own server (reviews check) and holds no token; of the config it reads one setting, which browser the page opens in, and never the key or the sign-in. The page writes every text it was sent as text, never as markup, loads nothing but its own two files and Apple's clips and covers under a content security policy sent with it, makes a link only of an address on `music.apple.com`, and sends nothing but a swap, to its own server (`scripts/page/preview.test.ts`, `scripts/lib/preview-server.test.ts`, `scripts/lib/config.test.ts`, `scripts/scripts.test.ts`; ADRs 7, 9 and 10).
- The sign-in server listens on both loopback addresses and nowhere else, takes a token only from its own origin with the value it put in the page, and serves the page with no `Referrer-Policy`, which Apple's sign-in window needs (`scripts/lib/connect-server.test.ts`).
- The plugin's name (`mezcla`), the skill's name (`playlist`) and the marketplace's name (`mezcla`) are what a user typed to install it and types to run it (`mezcla@mezcla`, `/mezcla:playlist`). Renaming one breaks every install, so it is a Large ticket, and the README changes with it (`playlist-skill/manifests.test.ts` for the plugin's and the marketplace's names; reviews check the skill's name and the README; `claude plugin validate .` and `claude plugin validate playlist-skill` say only that the manifests are well formed).
- Neither manifest names a `version`: not `plugin.json`, not the plugin's entry in `marketplace.json`. Claude Code then takes the commit as the plugin's version, so every merge to `main` is a new version and the README's two update commands (`claude plugin marketplace update mezcla`, then `claude plugin update mezcla@mezcla`) install it; a version written in either place stays the same from merge to merge and makes the update leave the old code in place. No PR bumps anything, and `claude plugin validate` is never run with `--strict`, which fails on a manifest with no version (`playlist-skill/manifests.test.ts`; ADR 8).
- What a user needs to know to install, update, set up or use the skill is in the root `README.md`, and in no other README. `SKILL.md` is what Claude needs to run a session; Claude in a session reads `SKILL.md`, not the README, so `SKILL.md` carries the setup steps Claude relays, and they agree with the README's (reviews check).

**Naming**

A name is read on one line of a diff by someone who cannot jump to where it is declared. The line a name stands on must be enough to know what kind of thing it is and whose it is. Lint enforces the first five, in `playlist-skill/`; the second needs types, so it holds for TypeScript only.

- Every function's name starts with a verb from the `VERBS` list in `eslint.config.js`: `getUser`, `buildQuery`, `isExpired`. A new verb is added there in the PR that needs it. `get` reads what is already there, `find` may return nothing, `build` and `make` put something together from arguments, `create` makes something that lives on and keeps state, `is`/`has`/`can`/`should` answer yes or no.
- A boolean's name says it is one: `isReady`, `hasLoaded`, never `ready` or `loaded`.
- A parameter is named, never destructured, and its fields are read through it: `formatUser(user)` and `user.name`.
- A name is a technical term, not part of a sentence: no articles or pronouns in it.
- A name is never a bare preposition: `position`, `start` and `end`, `min` and `max`, not `at`, `from`, `to`.
- Prefer the usual word of the trade to a description in plain English.
- Name a function by what the caller gets, not by how it works inside. If you cannot, it is probably doing two things: split it.
- Spell names out: `pendingRequests`, not `pending`; `translation`, not `t`.

**Conditions**

1. An `if` or a ternary tests one thing: a name, a call or a single comparison. Parts joined with `&&` or `||` go into a boolean constant first, whose name says what they mean together (lint).
2. Name the positive case and negate the name, not the parts.
3. When there is an `else`, the `if` tests the positive case (lint).
4. A branch that ends the function returns; what follows is not nested in an `else` (lint).
5. A chain of ternaries becomes a function with one `return` per case.
6. A comment sits directly above the line it explains.

**Functions and exports**

- A function with four or more arguments takes an options object with named fields.
- Anything exported only for tests goes through a single `export const __testing__ = { ... }` at the bottom of the module. Lint rejects importing it outside `*.test.ts`.

**Tests**

- Tests sit next to the code as `*.test.ts`, import the `.mjs` they test and run headless.
- A module is tested through what it exports, with a temporary config folder, a key generated on the spot and `apple-stub.ts` in place of Apple's `fetch`. The scripts are tested by running them as Node runs them, with `MEZCLA_CONFIG_DIR` set, and `preview.mjs` with `--no-open --port 0`, a `TMPDIR` of the test's own and a `--stop --page <page>` for every page a test started when it ends, so no server is left running (`scripts/scripts.test.ts`). The preview page's script is tested by running it on a stand-in for the browser written in the test, its dialog and the swap it sends included (`scripts/page/preview.test.ts`).
- `playlist-skill/manifests.test.ts` is the one test of no script: it reads the two manifests as JSON.
- No test runs a browser: that the sign-in page works in Safari, that the preview page and its dialog play Apple's clips, and that a playlist saved after swaps holds the swapped-in songs, is the owner's to verify against real Apple.
- A test file reads top-down: imports, `describe` blocks, then fixtures and helpers under a `// ---- Helpers ----` comment.
- `*.test.ts` is marked `linguist-generated` in `.gitattributes`, so a PR shows the product code first.

**Commands**

```
pnpm install
pnpm test
pnpm typecheck
pnpm lint
pnpm format
pnpm check                              # everything CI runs
claude plugin validate .                # the marketplace file
claude plugin validate playlist-skill   # the plugin. Both pass with a warning that no version is set, which
                                        # is meant; never with --strict, which fails on it (ADR 8)
claude --plugin-dir playlist-skill      # a session with the skill loaded from this folder. An agent starts one
                                        # only to see the skill listed; running the skill there is the human's
```

Before opening a PR, `pnpm install && pnpm check` must pass. Layout is Prettier's; every `if`, `else` and loop has braces (lint).

**Worktrees**

- Each ticket's worktree lives under `.worktrees/` (gitignored) and needs its own `pnpm install`.
- Nothing listens on a fixed port but what the user's own session starts: the sign-in (`connect.mjs`, 8791) and the preview pages' servers (`preview.mjs`, one a playlist on 8792 and the nine after it), each with `--port` for another. Tests take whatever port the system gives them.
- Put the exact command that loads the skill from the worktree in the final message, so the human can try it.

**Decisions**

Significant architectural choices are recorded in `docs/decisions/` as numbered ADRs: context, decision, consequences. Add one when you make a choice the next agent would otherwise have to rediscover. Never edit an accepted one; supersede it.
