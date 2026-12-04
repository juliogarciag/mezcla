**The project**

Mezcla is a public web app that turns a prompt into an Apple Music playlist. Anyone can use it with their own Anthropic API key, kept in their browser's local storage; people holding an invite code use the owner's key, up to 20 playlists a day per code. It is at its start: the repository holds the tooling only, and the stack (Remix 3 on Cloudflare Workers with D1) is not set up yet.

This file describes the structure the repository has and is growing into. Correct it in the same PR whenever what you build differs from what it says.

**Development process**

- Repository: https://github.com/juliogarciag/mezcla. Tickets live as Github issues; add every new ticket as a new issue. You can create tickets on your own.
- The session where a request arrives never does the work itself. It creates the ticket, gives it a short title (`ticketTitle`, and `ticketKebabTitle` in kebab case), starts a new agent session named `[ticketNumber] - {ticketTitle}`, and stays in the conversation with the human.
- The new session takes over the ticket: it assigns the ticket to itself and does everything below.
  - Size the ticket first. State Small, Medium or Large with a one-line reason, then proceed; nobody has to confirm. A `size:S`, `size:M` or `size:L` label overrides it. When a ticket fits no tier, pick the next one up.
    - Small: docs, config, or a data-only change. 1 independent review. Verified by running the change once.
    - Medium: <Fill in: what an ordinary feature looks like in this architecture>. 2 independent reviews.
    - Large: <Fill in: core, a change to how modules talk to each other, new architecture, anything needing an ADR>. 3 independent reviews and an ADR.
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
- Verification scripts and their output are working files, not part of the change. Keep them out of the PR: write them in a scratch folder, starting from a copy of `tools/verification-template/`.
- Proof is what a reviewer looks at: screenshots, a recording when the change is in how something moves, the scripts' pass/fail output. Push it to a branch named `proof/{ticketNumber}-{ticketKebabTitle}` that is never merged, and link it from the PR by commit SHA.
- A check that should keep holding after this ticket becomes a real test in the suite. Everything else is thrown away with the scratch folder.
- In scripts that drive the real app, assert on the app's state, read through the debug handle below. Never assert on frame counts, pixel counts or wall-clock timing: those fail on a loaded machine and say nothing about the product. Anything timing-sensitive is tested headlessly, where time is under the test's control.
- The final message lists every verification that was run with its result, where the proof is, and what was not verified. Do not claim a check you did not run.

**Stack**

- TypeScript (strict), pnpm, <bundler>, Vitest for tests, Playwright for scripts that drive the real app.
- One package: the root `package.json` holds every dependency and script.
- Look for a library or a platform feature before hand-writing infrastructure.
- <Fill in: frameworks, and anything deliberately not used.>

**Repository layout**

```
<Fill in: one line per folder that has a rule attached to it.>
docs/decisions/                 Architecture decision records.
tools/verification-template/    The maintained starting point for a ticket's verification scripts.
```

**Architecture rules (non-negotiable)**

<Fill in. Write each rule so that it ends by naming what enforces it: the lint rule, the tsconfig setting, or "reviews check". A rule nothing enforces is a wish.>

Two rules every project needs in some form:

- Say which shared files a feature may touch, one line each. Everything else a feature adds lives in its own folder, so parallel agents rarely edit the same file.
- Dev builds expose one debug handle (`window.__app` or the equivalent) that lets a script read the app's state and derive expected values from it instead of hardcoding numbers. It is stripped from production builds. Add to it when a check needs something new, and list the addition here.

**Naming**

A name is read on one line of a diff by someone who cannot jump to where it is declared. The line a name stands on must be enough to know what kind of thing it is and whose it is. Lint enforces the first five.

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

- Tests sit next to the code as `*.test.ts` and run headless.
- A test file reads top-down: imports, `describe` blocks, then fixtures and helpers under a `// ---- Helpers ----` comment.
- `*.test.ts` is marked `linguist-generated` in `.gitattributes`, so a PR shows the product code first.

**Commands**

```
pnpm install
pnpm dev          # PORT=<n> pnpm dev pins the port
pnpm test
pnpm typecheck
pnpm lint
pnpm format
pnpm check        # everything CI runs
```

Before opening a PR, `pnpm install && pnpm check` must pass. Layout is Prettier's; every `if`, `else` and loop has braces (lint).

**Worktrees and ports**

- Each ticket's worktree lives under `.worktrees/` (gitignored) and needs its own `pnpm install`.
- Nothing hardcodes a port. Pick one per ticket that no other session is likely to use (for example `5200 + ticketNumber`), and use different ports for verification scripts than for the server left running for the human.
- Put the exact `PORT=<n> pnpm dev` line in the final message so the human can restart it.

**Decisions**

Significant architectural choices are recorded in `docs/decisions/` as numbered ADRs: context, decision, consequences. Add one when you make a choice the next agent would otherwise have to rediscover. Never edit an accepted one; supersede it.
