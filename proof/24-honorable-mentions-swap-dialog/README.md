# Proof for ticket 24: honorable mentions with a swap dialog

Never merged. Code under test: branch `24-honorable-mentions-swap-dialog` at c29bd48
(`dry-run.txt` and screenshots 1 to 5 were made at 0efc149; 6 to 8 with the later CSS).

- `pnpm-check.txt`: `pnpm install && pnpm check` at 9c1d37c, 346 tests.
- `dry-run.txt`: the scripts run against a temporary `MEZCLA_CONFIG_DIR` and `TMPDIR`, with made-up
  ids and addresses: `--state`, a list with mentions, a swap as the page sends it (and the three
  refusals), the stale list refused, `--stop`. No Apple, no key.
- `1-` to `5-*.jpg`: the real page in a browser, served by that dry run: Swap buttons, the dialog,
  a mention chosen, the card marked after the swap, the old song among the mentions.
- `6-`, `7-*.jpg`: a 460x700 window with a very long title.
- `8-*.jpg`: a 460x480 window, the dialog scrolled to its end: Cancel and Confirm reachable.
- `9-*.jpg`: the bar as a slider, off before a clip has played (9c1d37c).

The addresses lead nowhere, so no clip played. Clips in the dialog and a save after swaps are the
owner's to verify against real Apple.
