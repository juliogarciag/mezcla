# Verification template

The starting point for the scripts that verify a ticket against the real app (`AGENTS.md`, "Done means verified, with proof"). It drives the app in a real browser with Playwright, asserts on the app's state through `window.__app` and on the local D1, and writes its proof to `proof/`.

## For a ticket

```
cp -r tools/verification-template .scratch/<ticketNumber>-<ticketKebabTitle>
PORT=<verification port> pnpm dev                      # in another terminal
BASE_URL=http://localhost:<verification port> node .scratch/<ticketNumber>-<ticketKebabTitle>/verify.mjs
```

- `.scratch/` is gitignored and inside the worktree, so the copy finds the repository's `node_modules` and never reaches the PR.
- `verify.mjs` holds the checks: replace the skeleton's with one check for each item of the ticket's checklist. `harness.mjs` is what they are written with.
- A run writes `proof/results.txt` (one PASS or FAIL line for each check, then the total) and a screenshot wherever a check calls `takeScreenshot`. Push that folder to the ticket's `proof/` branch.
- Every run ends with one more check than the script lists: that the page logged no error, no content security policy violation and no failed request. The browser logs an error for every response with a 4xx status, so a check that asks for one (posting a form that is refused) lists it in `expectedProblems`.
- Playwright needs its browser once on a machine: `pnpm exec playwright install chromium`.

## Rules

- Assert on state: `readAppState(page)` for the browser, `readDatabase(sql)` for D1. Never on frame counts, pixel counts or wall-clock timing.
- The debug handle exists in development builds only, so the scripts run against `pnpm dev`.
- When a check needs state the handle does not have, add a `recordDebugState` call to the component and list it in `AGENTS.md`.

## Keeping it working

The checks in `verify.mjs` are the skeleton's own, so the template can be run in place to see that it still works: `BASE_URL=http://localhost:<port> node tools/verification-template/verify.mjs`. Its `proof/` folder is gitignored.
