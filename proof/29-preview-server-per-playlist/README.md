# Proof for ticket 29: a preview server per playlist

Of commit `6fbdf49dd93f6f1e9965d142fc4e3e61d71e7685` on `29-preview-server-per-playlist`. Nothing here reached Apple or the real config folder: every run used a temporary `MEZCLA_CONFIG_DIR` and `TMPDIR`, `--no-open` and `--port 0`. No file holds a key: a server's key is never printed.

| File | What was run | Result |
| --- | --- | --- |
| `pnpm-check.txt` | `pnpm install && pnpm check` | 16 test files, 363 tests passed; typecheck, lint, format and knip clean |
| `dry-run.txt` | `node dry-run.mjs`: `preview.mjs` run as two sessions would | 24 checks, 24 passed |
| `dry-run.mjs` | the script of that dry run | |
| `plugin-validate.txt` | `claude plugin validate .` and `claude plugin validate playlist-skill` | both pass, with the warning that no version is set, which is meant (ADR 8) |

## What the dry run shows

1. Two first lists start two servers, on two ports, with two pages (`<port>-<id>`).
2. A swap is made on each page.
3. Each `--state --page` prints its own list with its own swap.
4. Session A sends a revised list with the revision it read: it goes to A's server, none is started, and B's state is byte for byte what it was.
5. B sends a list that would undo its unread swap: B's server refuses it in words, and A's list is untouched.
6. `--stop` and `--state` with no `--page` are refused; a page with A's port and another id stops nothing; both servers still serve.
7. A stops its server: A's port answers nothing, B still serves. A list for A's stopped page is refused in words and starts nothing; `--state` says `isRunning: false`.
8. B stops its server. Two records are left, one a port; the config folder was never made.

## Not verified by an agent

Two real Claude Code sessions at once against real Apple, each keeping its own `page` through a conversation, with swaps on both pages and both playlists saved. That is the owner's to run.
