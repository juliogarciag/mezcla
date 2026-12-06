# Proof for ticket 30: add songs to a playlist that is already saved

Run on commit 9dc9f834a3647a653374b891572c0b80a21f5de4 of `30-add-songs-to-saved-playlist`. Nothing here reached Apple, and nothing here holds a secret.

- `pnpm-check.txt`: `pnpm check` (tests, types, lint, format, knip), passing.
- `tests-verbose.txt`: every test of `library.test.ts`, `apple-music-api.test.ts` and `scripts.test.ts` by name. Apple is the stub in all of them.
- `dry-run.txt`: `add.mjs` run by `dry-run.sh` with a temporary `MEZCLA_CONFIG_DIR`: input that is wrong is refused before anything is read, and input that is right stops at the config.
- `plugin-validate.txt`: `claude plugin validate .` and `claude plugin validate playlist-skill`.
- `allowed-tools.txt`: the line of `SKILL.md` that pre-approves scripts; `add.mjs` is not on it.
