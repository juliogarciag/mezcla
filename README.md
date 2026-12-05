# Proof for ticket 19: the plugin has no version, and the commit is its version

Run on 2026-12-05 at branch `19-plugin-version`, commit `37c14e1bb8f193e34132344fa2e213ea03249210`, with Claude Code 2.1.337. No file here holds a secret; nothing here reached Apple or GitHub's copy of the marketplace.

| File | What it shows |
| --- | --- |
| `01-pnpm-check.txt` | `pnpm install && pnpm check`: 225 tests, type check, lint, format and knip, exit 0. |
| `02-plugin-validate.txt` | `claude plugin validate .` and `claude plugin validate playlist-skill` pass (exit 0) with the one warning that no version is set; `--strict` fails on it (exit 1), which is why the project does not use it. |
| `03-test-fails-with-version.txt` | `playlist-skill/manifests.test.ts` fails when `"version"` is put back in `plugin.json`, fails when it is put in the marketplace entry, and passes with the manifests as committed. Run at `dc58bde`; the test's assertions have not changed since. |
| `04-update-rehearsal.txt` | Output of `rehearse.sh`: a throwaway copy of the repository added as a marketplace from a folder, in a temporary `CLAUDE_CONFIG_DIR`. With the version kept, a new commit leaves the install at 0.1.0. With it removed, the two update commands move the install from 0.1.0 to the commit, then to each later commit, inside and outside `playlist-skill/`. Run at `dc58bde`; the manifests have not changed since. |
| `05-update-rehearsal-git-remote.txt` | Output of `rehearse-git-remote.sh`: the same with the marketplace added from a git remote (a bare repository on the same machine behind a made-up address). It also shows `claude plugin update` alone answering "already at the latest version (0.1.0)" until `claude plugin marketplace update` has run. Run at `dc58bde`. |
| `rehearse.sh`, `rehearse-git-remote.sh` | The two rehearsal scripts. |

Not shown here, because only the owner can: the same two commands against the marketplace added from GitHub, on the machine where the plugin is installed, after the merge.
