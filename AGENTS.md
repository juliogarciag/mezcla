**The project**

Mezcla is a public web app that turns a prompt into an Apple Music playlist. Anyone can use it with their own Anthropic API key, kept in their browser's local storage; people holding an invite code use the owner's key, up to 20 playlists a day per code. The repository holds the stack (Remix 3 on a Cloudflare Worker, a D1 database, sessions, and code that runs in the browser), the gate (invite codes with a daily quota, and the visitor's own key in local storage: `docs/decisions/0002-access-is-an-invite-on-the-session-or-a-key-in-the-browser.md`) and the playlist builder (Claude picks the songs; the browser finds them in Apple Music and saves the playlist: `docs/decisions/0003-the-browser-talks-to-apple-and-the-server-only-signs-and-counts.md`). Nothing has been created on Cloudflare: `wrangler.jsonc` holds a placeholder for the production database.

Next to the web app, and sharing nothing with it at run time, is the playlist skill (`playlist-skill/`): a Claude Code plugin where Claude Code picks the songs in conversation and local scripts sign in to Apple Music, search the catalog and save the playlist, with the user's own Apple key and no server (`docs/decisions/0004-the-playlist-skill-runs-on-the-users-machine-with-their-own-apple-key.md`).

This file describes the structure the repository has and is growing into. Correct it in the same PR whenever what you build differs from what it says.

**Development process**

- Repository: https://github.com/juliogarciag/mezcla. Tickets live as Github issues; add every new ticket as a new issue. You can create tickets on your own.
- The session where a request arrives never does the work itself. It creates the ticket, gives it a short title (`ticketTitle`, and `ticketKebabTitle` in kebab case), starts a new agent session named `[ticketNumber] - {ticketTitle}`, and stays in the conversation with the human.
- The new session takes over the ticket: it assigns the ticket to itself and does everything below.
  - Size the ticket first. State Small, Medium or Large with a one-line reason, then proceed; nobody has to confirm. A `size:S`, `size:M` or `size:L` label overrides it. When a ticket fits no tier, pick the next one up.
    - Small: docs, config, or a data-only change. 1 independent review. Verified by running the change once.
    - Medium: an ordinary feature built from the pieces that exist: routes, a controller and its pages under `app/actions/`, queries under `app/data/`, a migration, client entries in a `public/` folder. 2 independent reviews.
    - Large: a change to what every feature stands on: `worker.ts`, the middleware stack in `app/router.ts`, the session storage, the content security policy, `tools/browser-bundle.js` or the browser entry module, a new binding or external service, or anything that needs an ADR. 3 independent reviews and an ADR.
    - A security pass is added to any tier when the change adds a dependency or reads anything from outside the app: storage, the URL, a file, the network.
  - Review rounds are capped: apply must-fix findings and re-review once. If the second round still finds a must-fix, fix it and say so in the PR; there is no third round. Should-fix findings go into one unreviewed follow-up commit or into a ticket.
  - A ticket whose result is only findings reports them in its final message and proposes tickets. It gets no worktree, branch or PR.
  - Work in a git worktree named `{ticketNumber}-{ticketKebabTitle}` with a branch of the same name, cut from `origin/main` after a fetch. A ticket that needs an unmerged ticket's code merges that branch into its own (never a rebase).
  - Every PR's base is `main`, and tickets aim for one PR each. The PR body is `.github/pull_request_template.md` filled in, leading with a plain summary of what changed and why.
  - When the PR is ready, the result is ready to try without being asked: a dev server running from the worktree on a pinned port, with the URL and the proof in the final message.
  - Once a human has approved the PR, you merge it.

**Done means verified, with proof**

- The work is done only when it has been verified in its entirety from the perspective of its highest-level user. For a user-facing change that means driving the real app, equal in scope to an end-to-end test. Passing unit tests is not that.
- Decide what you will verify before you build, and write it in the ticket as a checklist.
- Verification scripts and their output are working files, not part of the change. Keep them out of the PR: write them in `.scratch/{ticketNumber}-{ticketKebabTitle}/` inside the worktree (gitignored), starting from a copy of `tools/verification-template/`. Its README has the commands.
- Proof is what a reviewer looks at: screenshots, a recording when the change is in how something moves, the scripts' pass/fail output. Push it to a branch named `proof/{ticketNumber}-{ticketKebabTitle}` that is never merged, and link it from the PR by commit SHA.
- A check that should keep holding after this ticket becomes a real test in the suite. Everything else is thrown away with the scratch folder.
- In scripts that drive the real app, assert on the app's state, read through the debug handle below. Never assert on frame counts, pixel counts or wall-clock timing: those fail on a loaded machine and say nothing about the product. Anything timing-sensitive is tested headlessly, where time is under the test's control.
- The final message lists every verification that was run with its result, where the proof is, and what was not verified. Do not claim a check you did not run.

**Stack**

- TypeScript (strict), pnpm, Vitest for tests, Playwright for scripts that drive the real app.
- Two bundlers, one command. Wrangler bundles and runs the Worker (`worker.ts`). Before it does, it runs `tools/build-browser.js`, where esbuild bundles the code for the browser into `dist/browser/`, which Cloudflare serves as static assets. `pnpm dev` and `pnpm release` do both; there is no other build step. See `docs/decisions/0001-browser-code-is-bundled-at-build-time.md`.
- One package: the root `package.json` holds every dependency and script.
- Look for a library or a platform feature before hand-writing infrastructure.
- Remix 3 (the `remix` package): `remix/router` and `remix/routes` for routing, `remix/component` for UI rendered on the server and hydrated in the browser, `remix/session` and `remix/cookie` with their middleware for sessions. Its guides and API docs are in `node_modules/remix/INDEX.md`; read the guide for an area before building in it.
- Cloudflare Workers is the runtime and D1 the database. Queries are SQL through D1's own API in `app/data/`; schema changes are SQL files in `migrations/`.
- Deliberately not used: `remix/assets` and import maps (they need a file system at request time, which a Worker does not have: ADR 1), `remix/data-table` (its SQLite driver needs a synchronous client, D1 is asynchronous), Remix's Node-only pieces (`remix/node-fetch-server`, `remix/middleware/static`, `remix/session-storage/fs`, `remix test`), and Cloudflare's global types (see `tsconfig.json`: import them by name from `@cloudflare/workers-types`).
- Claude is asked through the official SDK (`@anthropic-ai/sdk`), in the Worker and in the browser. Apple Music is reached with `fetch` and Apple's MusicKit script, loaded from Apple at run time; the developer token is signed with WebCrypto, no JWT library.
- There is no login. A session is a browser, not a person.

**Repository layout**

```
worker.ts                       The Worker entry. The only file that reads the platform's bindings (`env`).
wrangler.jsonc                  The Worker's bindings, its build command and its static assets.
migrations/                     D1 migrations: numbered SQL files, applied in order, never edited once merged.
app/routes.ts                   Every URL of the app. Links are built from it (`routes.home.href()`), never typed out.
app/router.ts                   The middleware stack, and which controller answers which routes.
app/actions/playlist/           The playlist routes: the developer token, and Claude on the owner's key for an invite.
app/actions/public/             The home page's client entries: the builder (`playlist-builder.tsx`), its calls to
                                Apple (`apple-music.ts`) and to Claude by either path (`playlist-requests.ts`), and
                                `playlist-generation.ts`: asking Claude, shared by the Worker and the browser.
app/actions/                    Controllers, and the UI only they render. `controller.tsx` answers the top-level
                                routes; a nested route map gets `app/actions/<route key>/controller.ts(x)`. A page
                                or component that one controller renders sits next to it (`home-page.tsx`,
                                `invite/invite-page.tsx`).
app/data/                       Everything that reads or writes D1 or the session. The app's only SQL, with `migrations/`.
app/middleware/                 Middleware that loads something onto the request context (`access.ts`: `context.access`).
app/ui/                         Components shared by more than one route area (`document.tsx`).
app/**/public/                  The only code the browser is served. A `public/` folder sits next to its narrowest
                                owner (`app/actions/public/`, `app/ui/public/`).
app/ui/public/entry.ts          The browser's entry module, loaded by every page. It sets the debug handle.
tools/browser-bundle.js         Bundles the `public/` folders. `tools/build-browser.js` runs it for Wrangler,
                                into `dist/browser/` (gitignored).
tools/test-database.ts          The local D1 that tests run on, with every migration applied.
tools/invite.ts                 The owner's scripts that create, list and revoke invites (`pnpm invite:*`).
tools/invite-commands.ts        The SQL those scripts run: the only SQL outside `app/data/` and `migrations/` but tests'.
playlist-skill/                 The playlist skill, a Claude Code plugin (`.claude-plugin/plugin.json`, `README.md`).
playlist-skill/skills/playlist/ `SKILL.md`: how Claude runs a playlist session. `scripts/`: `connect.mjs`, `check.mjs`,
                                `search.mjs` and `save.mjs`, thin over `scripts/lib/`; `scripts/page/` is the sign-in
                                page, the skill's only code for a browser.
.claude-plugin/marketplace.json Lists the skill, so it installs as a plugin from this repository.
docs/decisions/                 Architecture decision records.
tools/verification-template/    The maintained starting point for a ticket's verification scripts.
```

**Architecture rules (non-negotiable)**

Each rule ends by naming what enforces it.

- The app is `createAppRouter(options)`: everything it takes from the platform (the database, the secrets) comes in through `AppRouterOptions`. Nothing under `app/` reads `env`, `process.env` or `cloudflare:workers`, so a test builds the whole app with a local D1 (lint for `process` and Node's other globals; reviews check the rest).
- The app's SQL lives in `app/data/` and `migrations/` only. Controllers and middleware call functions from `app/data/`. Tests and verification scripts query the database themselves, to check what the app wrote or to set up a case (reviews check).
- Invites are created and revoked by the owner's scripts only: their SQL is in `tools/invite-commands.ts`, and nothing under `app/` writes to the `invites` table. `wrangler d1 execute` takes SQL as text, so that module puts in only numbers it checked and text it quoted (`tools/invite-commands.test.ts`; reviews check the rest).
- The app writes session rows in `app/data/session-storage.ts` only. What a feature keeps in the session has its own module in `app/data/` that owns its key and checks what it reads (`session-invite.ts`); controllers never call `session.get` or `session.set` themselves (reviews check). A visitor who stores nothing gets no cookie and no row, and a session that loses the last thing it held is destroyed (the router tests for the home page and for leaving an invite).
- What a request may do on the owner's Anthropic key is `context.access`, set by `app/middleware/access.ts` on every request: `{ kind: 'none' }`, or `{ kind: 'invite', invite }` when the session's invite exists and is not revoked. Controllers and the playlist builder read `context.access`; only that middleware calls `readSessionInviteId`, because the id in the session says what was redeemed, not that it still stands (the router tests for a revoked invite; reviews check).
- A playlist built on the owner's key is counted first, by `consumeInvitePlaylist` in `app/data/invites.ts`, and built only when it answers `isAllowed`; a replacement song the same way, by `consumeInviteReplacement`, up to 100 a day for each invite. The count is given back, with the timestamp it was taken with, only when the request cost the owner nothing: an error status from Anthropic, or no connection (`restoreInvitePlaylist`, `restoreInviteReplacement`). An answer Anthropic was paid for stays counted even when it holds nothing usable, or a visitor could spend the owner's key without end. Nothing but those four functions writes to `invite_usage`, and only `answerOnOwnerKey` in `app/actions/playlist/controller.ts` calls them (`app/data/invites.test.ts`, `app/actions/playlist/controller.test.ts`; reviews check).
- Claude is asked in one module, `app/actions/public/playlist-generation.ts`, on both paths: the Worker with the owner's key, the browser with the visitor's. The model, the prompts, the limits (`readPlaylistRequest`, `readReplacementRequest`) and the output budget are there and nowhere else, and the routes that spend the owner's key check every request with those functions before counting it (`app/actions/playlist/controller.test.ts`).
- Everything with Apple Music happens in the browser, in `app/actions/public/apple-music.ts`: the sign-in, the catalog search, the save. The visitor's Music User Token goes to `api.music.apple.com` and nowhere else: no route takes one, no request to Mezcla carries it, no debug state holds it, and the app stores it nowhere. The server's only part is `GET /playlist/developer-token`, which signs a token that lasts an hour and works from the request's own origin only (`app/actions/playlist/controller.test.ts`; reviews check; a ticket that touches it records the page's requests in its verification).
- The secrets are read in `worker.ts` and passed through `AppRouterOptions`: `ANTHROPIC_API_KEY`, and `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_MUSIC_PRIVATE_KEY` together. Each is optional: without it, what needs it answers 503 `not_configured` and the rest of the app works (`worker.test.ts`, `app/actions/playlist/controller.test.ts`). No test and no verification script calls Anthropic or Apple: tests pass `fetchAnthropic`, a verification server sets `ANTHROPIC_BASE_URL` to a local stub, and the browser's calls are intercepted.
- An invite code is in a POST body or in a URL fragment, never in a path or a query, so it stays out of request logs. Only its SHA-256 is stored (`app/data/invite-code.ts`; the router test for a code in the URL). A link redeems by itself only in a session without an invite: a link must not swap the invite a visitor has (reviews check).
- The visitor's own Anthropic key never reaches the server. `app/actions/public/own-key-storage.ts` is the only module that reads or writes it; its field is in no `<form>` and has no `name`, and exists only once the component has hydrated; no request to Mezcla carries it and no debug state holds it. It leaves the browser in one place: `app/actions/public/playlist-requests.ts` gives it to the Anthropic SDK, which sends it to `api.anthropic.com` (reviews check; a ticket that touches it records the page's requests in its verification).
- A request that changes something is a POST, so `cop()` in the router refuses it when another site sent it (the router tests for a cross-site POST).
- Every page is sent with the content security policy in `app/middleware/content-security-policy.ts`: scripts and styles need the request's nonce. `render()` stamps what it generates; a `<script>` or `<style>` written by hand takes `nonce={getCspNonce(context)}`, passed to the component as a prop. No inline event handlers or `style` attributes. Loading anything from another origin (an image, a font, a `fetch` to an API) is a change to that policy, and the policy names each host it allows and why: today the five the playlist builder needs, listed in ADR 3 (the router test for the policy; the browser refuses the rest, and the verification harness fails on what the browser refuses).
- The browser is served only modules in a `public/` folder under `app/`, with everything they import, so importing a module from one publishes it. A public module imports packages, its own folder, other `public/` folders and `app/routes.ts`, and nothing else of the app; `app/routes.ts` imports nothing of the app. No public module holds a secret (the build throws when the bundle holds any other module of the app: `tools/browser-bundle.js`; lint flags the import earlier).
- Code outside `public/` folders runs in the Worker only and never touches `window`, `document` or `localStorage` (lint).
- A component that runs in the browser is a client entry: `clientEntry('<URL of its module>#<ExportName>', function ExportName(handle) { ... })` in a `public/` folder, where the URL is `/assets/` followed by the module's path with `.js` for its extension, and the component is exported under the name in the id (`tools/browser-bundle.test.ts`, which also checks that every `/assets/` URL written in `app/` is a file the build writes). Its props cross to the browser as JSON: plain data only. Setup and render also run on the server, so `window`, `document` and `localStorage` are touched only in event handlers and queued tasks (reviews check).
- A component takes props and renders; it never queries, wherever it lives (reviews check).
- The shared files a feature may touch: `app/routes.ts` (its routes), `app/router.ts` (one `router.map` line), `eslint.config.js` (a new verb), `package.json` (a script of its own), `AGENTS.md` (what it adds to the debug handle), and a new file in `migrations/`. Everything else a feature adds goes in its own files: its controller and the UI only that controller renders under `app/actions/`, its queries under `app/data/`. A component moves to `app/ui/` when a second route area needs it (reviews check).
- Development builds expose one debug handle, `window.__app`, set by `app/ui/public/entry.ts` once the page has hydrated. It lets a script read the app's state and derive expected values from it instead of hardcoding numbers. Production builds do not have it: the code sits under `if (isDevelopmentBuild)`, a constant that is true only in the bundle `pnpm dev` builds (`MEZCLA_BUILD=development`) and that the build removes with its branch everywhere else (`tools/browser-bundle.test.ts`). Development-only browser code goes under that constant, in a module the Worker does not render.
- A component adds its state to the handle with `recordDebugState({ name, readState, signal })` from a queued task, where `signal` is `handle.signal` read during setup; the state is forgotten when the component is removed. One live component for each name: a component that can be on a page more than once puts what tells its instances apart in the name (`recordDebugState` throws on a name that is taken). Add to the handle when a check needs something new, and list the addition here (reviews check). What it has:
  - `window.__app.readState()` returns one field for each recorded name.
  - `ownKey`: `{ status, maskedKey, errorMessage }`, the home page's own key panel. `status` is `unknown` until the browser has read its local storage, then `missing` or `saved`. Never the key.
  - `playlistBuilder`: `{ phase, appleMusicStatus, generationPath, inviteRemaining, songCount, playlistName, songs, matchedCount, page, pageCount, replacingIndex, playingIndex, savedPlaylistId, errorMessage }`, the home page's builder. `phase` is `input`, `connecting`, `generating`, `searching`, `review`, `saving` or `done`; `generationPath` is `invite` or `ownKey` once songs came back; `songs` is `{ artist, title, isMatched }` for each. Never a key or a token.
  - `inviteRemaining`: `{ remainingToday }`, the number the home page shows for the session's invite, which follows the server's answers without a reload. Only on a page with an invite.
  - `redeemInviteForm`: `{ hasPostedLinkCode, hasHeldLinkCode, errorMessage }`, the invite page's form: whether it posted a link's code by itself, or left it in the field because the session has an invite. Never the code.

State the browser cannot see is read from the local D1: `pnpm wrangler d1 execute mezcla --local --command "..."`, or `readDatabase(sql)` in a verification script.

**The playlist skill (non-negotiable)**

The rules above are the web app's. These are the skill's; ADR 4 has the reasons.

- The skill imports nothing from `app/` and `app/` nothing from it. Its scripts are plain `.mjs` with no dependency and no build, so Node runs an installed copy as it is (reviews check).
- No agent reads, prints, copies or looks for what is in `~/.config/mezcla/`: the user's Apple key (`config.jsonc`, `private-key.p8`) and their Apple Music sign-in (`user-token.json`). The user fills in the config and runs every step that reaches real Apple. Tests work in a temporary folder (passed to the functions, or as `MEZCLA_CONFIG_DIR` to a script they run, as a dry run does), sign with a key generated on the spot and answer for Apple with `scripts/lib/apple-stub.ts`: no test reaches Apple (reviews check).
- The Music User Token leaves the machine in `scripts/lib/apple-music-api.mjs` only, for `api.music.apple.com` only, on a request that follows no redirect; the developer token goes there and to the local sign-in page. Neither is stored in the repository, and the developer token is stored nowhere (`scripts/lib/apple-music-api.test.ts`, `scripts/lib/catalog-search.test.ts`, `scripts/lib/library.test.ts`).
- No script writes a secret to its output: not the key, not a token, not the Team ID or the Key ID. A message names the file and the field (`scripts/lib/config.test.ts`, `scripts/lib/developer-token.test.ts`, `scripts/scripts.test.ts`; reviews check).
- `search.mjs` says of every match whether its title and its artist are the ones asked for, and `SKILL.md` has Claude raise each one that is not: a wrong song is never saved unseen (`scripts/lib/catalog-search.test.ts`; reviews check `SKILL.md`).
- `save.mjs` is the only script that changes the user's library and `SKILL.md` does not pre-approve it. `search.mjs` and `save.mjs` take their input on standard input only, and no script opens a path from its command line: the scripts read the config folder, the key file the config names and the skill's own sign-in page (`scripts/scripts.test.ts` for a path given to `search.mjs`; reviews check the rest).
- The sign-in server listens on both loopback addresses and nowhere else, takes a token only from its own origin with the value it put in the page, and serves the page with no `Referrer-Policy`, which Apple's sign-in window needs (`scripts/lib/connect-server.test.ts`).
- The skill is verified by its tests and by the owner running it against real Apple. A dev server on a pinned port and the debug handle do not apply to it; the PR says what the owner ran.

**Naming**

A name is read on one line of a diff by someone who cannot jump to where it is declared. The line a name stands on must be enough to know what kind of thing it is and whose it is. Lint enforces the first five, in `app/`, `worker.ts`, `tools/` and `playlist-skill/`; the second needs types, so it holds for TypeScript only.

- Every function's name starts with a verb from the `VERBS` list in `eslint.config.js`: `getUser`, `buildQuery`, `isExpired`. A new verb is added there in the PR that needs it. Remix names two kinds of function itself: a component is a noun in PascalCase (`HomePage`), and a controller's actions are keyed by the names of their routes (`home`). `get` reads what is already there, `find` may return nothing, `build` and `make` put something together from arguments, `create` makes something that lives on and keeps state, `is`/`has`/`can`/`should` answer yes or no.
- A boolean's name says it is one: `isReady`, `hasLoaded`, never `ready` or `loaded`.
- A parameter is named, never destructured, and its fields are read through it: `formatUser(user)` and `user.name`.
- A name is a technical term, not part of a sentence: no articles or pronouns in it.
- A name is never a bare preposition: `position`, `start` and `end`, `min` and `max`, not `at`, `from`, `to`. The one exception is `on`, Remix's event mixin, which a component (`*.tsx`) imports under its own name.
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

- Tests sit next to the code as `*.test.ts` and run headless. The skill's are next to its scripts and import the `.mjs` they test.
- The app is tested through its router: build it with `createAppRouter` on `createTestDatabase()` from `tools/test-database.ts` (a local Miniflare D1 with every migration applied) and call `router.fetch`. Nothing is mocked below the router.
- A `public/` module with logic of its own that needs no page is tested by itself, with the browser's `fetch` and `localStorage` stubbed (`app/actions/public/playlist-requests.test.ts`).
- Static assets are not served by `router.fetch`, and no test runs a browser: that a component hydrates is verified by driving the real app. What the build writes is tested by building it (`tools/browser-bundle.test.ts`).
- A test file reads top-down: imports, `describe` blocks, then fixtures and helpers under a `// ---- Helpers ----` comment.
- `*.test.ts` is marked `linguist-generated` in `.gitattributes`, so a PR shows the product code first.

**Commands**

```
pnpm install
cp .dev.vars.example .dev.vars   # once: the local session secret. The owner's Anthropic and MusicKit secrets go
                                 # here too; without them the app runs and says what is not configured
pnpm db:migrate                  # applies migrations/ to the local D1 under .wrangler/
pnpm db:migrate:remote           # the same on the production database. Not before it exists: see wrangler.jsonc
pnpm invite:create <label>       # prints the invite's link and code once. --quota <n> (20, at least 1), --origin <url>
pnpm invite:list                 # every invite with what it used today
pnpm invite:revoke <id>          # the invite gives no access from the next request
                                 # each takes --local (default) or --remote, the production database
pnpm dev                         # PORT=<n> pnpm dev pins the port (5200 without it)
pnpm build:browser               # the production browser bundle alone; pnpm dev and pnpm release run it themselves
pnpm test
pnpm typecheck
pnpm lint
pnpm format
pnpm check                       # everything CI runs
pnpm release                     # wrangler deploy. Not before the production database exists: see wrangler.jsonc
```

Before opening a PR, `pnpm install && pnpm check` must pass. Layout is Prettier's; every `if`, `else` and loop has braces (lint).

**Worktrees and ports**

- Each ticket's worktree lives under `.worktrees/` (gitignored) and needs its own `pnpm install`, `.dev.vars` and `pnpm db:migrate`: the local D1 is under the worktree's `.wrangler/`, so worktrees do not share data. There is no development bypass of the gate: to use an invite locally, create one with `pnpm invite:create` (it prints the link for `PORT`, or 5200).
- Nothing hardcodes a port but one default: `pnpm dev` without `PORT` listens on 5200, which is the main checkout's (`.claude/launch.json` starts it there). A worktree always sets `PORT`. Pick one per ticket that no other session is likely to use (for example `5200 + ticketNumber`), and use different ports for verification scripts than for the server left running for the human.
- Put the exact `PORT=<n> pnpm dev` line in the final message so the human can restart it.

**Decisions**

Significant architectural choices are recorded in `docs/decisions/` as numbered ADRs: context, decision, consequences. Add one when you make a choice the next agent would otherwise have to rediscover. Never edit an accepted one; supersede it.
