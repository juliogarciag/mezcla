# 5. The web app is removed, and the repository is the skill

Status: accepted (2026-12-04, ticket #13)

Supersedes ADR 1 (browser code is bundled at build time), ADR 2 (access is an invite on the session or a key in the browser) and ADR 3 (the browser talks to Apple, and the server only signs and counts). They are kept, unedited, as the record of what was built and why; nothing they describe is in the repository any more.

## Context

Mezcla was built as a public web app: Remix 3 on a Cloudflare Worker, a D1 database, sessions, invite codes with a daily quota on the owner's Anthropic key, a visitor's own key in the browser, and a playlist builder that asked Claude for songs and had the browser find and save them in Apple Music (ADRs 1 to 3, tickets #1, #6 and #8).

ADR 4 recorded why that was the wrong shape for its owner: it spends the owner's Anthropic money, it fixes the model, a list cannot be discussed without building more interface, and Apple's sign-in failed in the owner's daily browser. The playlist skill replaced it, and ADR 4 left the app in place with "whether it goes is a later decision".

Since then:

- The skill has run against real Apple with the owner's key: sign-in, check, search and save. The web app never did. ADR 3 was verified on stubs, and nothing was ever created on Cloudflare: no Worker, no database, no secret.
- The app and the skill shared nothing at run time, by ADR 4's own rule. The skill's tests import only the skill's modules, Node's and Vitest.
- Keeping the app meant keeping what it stood on in step with nothing that used it: two bundlers, a local D1 for tests, a browser-driving verification harness, and most of `AGENTS.md`, whose rules an agent had to read past to find the skill's.

The owner decided the app goes, and that the repository's front page should tell a stranger how to install the skill from GitHub.

## Decision

- **The web app is deleted, with everything that only served it**: `app/`, `worker.ts` and its test, `wrangler.jsonc`, `migrations/`, `.dev.vars.example`, all of `tools/` (the browser bundler, the test database, the invite scripts, the verification template), `.claude/launch.json`, their scripts in `package.json`, and their dependencies (`remix`, `@anthropic-ai/sdk`, `wrangler`, `miniflare`, `esbuild`, `playwright`, `@cloudflare/workers-types`). The repository has no runtime dependency left.
- **It is deleted, not archived in place.** The code is in the history: the last commit that holds it is `b66a873` (the merge of PR #12). A folder of dead code would still be linted, type-checked and read.
- **What checks the skill stays, cut down to the skill**: Vitest, the type checker (for the tests and what they import), ESLint with the naming and condition rules, Prettier, knip and the CI job that runs them. The lint blocks for the app's Worker and browser globals, Remix components, controllers and the `public/` import boundary are gone, since nothing they matched exists; the one for the sign-in page's browser globals stays. The `VERBS` list is left as it was: it is the project's vocabulary, and a verb the skill does not use yet costs nothing.
- **The type checker keeps the `DOM` library.** The skill's tests name Fetch and WebCrypto types (`RequestInfo`, `CryptoKeyPair`) that Node has as values and `@types/node` does not all name. It was found by removing it.
- **The lockfile is written again from `package.json`**, and the `pnpm.onlyBuiltDependencies` setting is gone. `esbuild` was allowed to run its install script for the app's bundler; pruning the old lockfile kept it, as an optional peer of Vite that nothing asks for. A new resolution has no package with an install script.
- **The verification template is deleted too.** It drove a web page with Playwright and read `window.__app`; the skill has neither. A ticket's working scripts still go in `.scratch/`, and its proof on a `proof/` branch, as `AGENTS.md` says.
- **The root `README.md` is the skill's front page and the one place its instructions live**: what it needs, how to install it, how to set it up and use it. Installing from GitHub with the `claude plugin` commands comes first, then the same as slash commands, then a checkout. `playlist-skill/README.md` is cut down to a pointer, so no instruction is in two READMEs. `SKILL.md` still carries the setup steps Claude relays, because Claude in a session reads `SKILL.md`, not the README; the two have to agree. The setup section is written for someone with no checkout: the skill itself creates the config files and names the sign-in command with its real path, which the README of ADR 4 gave as a path inside a checkout.
- **`AGENTS.md` describes the skill only.** The sizing tiers, which named the app's files, are restated for the skill: Large is now anything where a secret is read, stored or sent, a new `fetch`, the sign-in server and page, what `SKILL.md` pre-approves, a first dependency, a new external service, the packaging, or an ADR. The step that left a dev server running on a pinned port becomes the command that loads the skill from the worktree, which the human uses to run the skill: in such a session the pre-approved scripts read the real config folder, so an agent starts one only to see the skill listed. Two rules are added: the three names a user types (`mezcla@mezcla`, `/mezcla:playlist`) are not renamed lightly, and the README and `SKILL.md` agree where both give a setup step.
- **The open tickets about the app are closed as not planned when this ticket's PR opens**: #2 (expired session rows), #3 (first deploy), #4 (browser verification in CI) and #9 (what the reviews of the playlist builder left for later).

## Consequences

- Anyone who wanted the web app has to take it from the history. Its ADRs describe a design that was never run against real Apple or deployed.
- The repository is small enough to read in one sitting: one plugin and nine test files.
- `pnpm check` is the whole of what CI can say about the skill. Everything that reaches real Apple is still verified by the owner by hand (ADR 4), and no agent can stand in for that.
- Installing from GitHub reads the default branch, so it cannot be tried before a change is merged. A change to the marketplace file or the plugin's manifest is validated with `claude plugin validate` and loaded with `claude --plugin-dir`, and the owner runs the two install commands after the merge.
- The names `mezcla` and `playlist` are now public: a rename breaks installs that exist.
- The developer and the user need different Nodes: the scripts say 20 or later, the repository's tooling asks for 24. Nothing tests the scripts on Node 20.
