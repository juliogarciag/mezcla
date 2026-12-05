# Proof for ticket 17: live preview page

Run by the agent at commit c153d7a of `17-live-preview-page`. No step reached Apple, and nothing
in `~/.config/mezcla/` was read. Addresses in the lists are made up; no clip was pressed.

- `pnpm-check.txt`: `pnpm check` (222 tests, typecheck, lint, format, knip), all passing.
- `plugin-validate.txt`: `claude plugin validate .` and `claude plugin validate playlist-skill`, both passing.
- `plugin-load.txt`: the skill listed in a session started with `--plugin-dir` (taken at the first commit; the
  manifests have not changed since).
- `verify.sh` and `verify-output.txt`: the dry run, 31 of 31 lines PASS. Temporary `MEZCLA_CONFIG_DIR` and
  `TMPDIR`, no browser: start, send two lists, read the stream and the state, requests without proof of the
  key refused, option limits, idle shutdown after 6 real seconds, start again, `--stop`, no process left.
- `browser-check.txt`: the page in the Claude app's browser pane, read through its DOM: first list drawn,
  a second list applied in place (same card element kept, keyboard kept on its button, no console error).
- `page-after-update-final.jpg`: the page after that second list, at the final commit.
- `page-light.jpg`, `page-dark-narrow-after-update.jpg`: the page at the first commit (e64def2), light and
  dark/narrow. Since then the number column is 6px wider and "no match"/"no clip" notes are in the warning colour.
