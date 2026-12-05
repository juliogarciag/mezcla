# 8. The plugin has no version, and the commit is its version

Status: accepted (2026-12-05, ticket #19)

Adds to ADR 4, which made the skill a plugin that installs from this repository, and to ADR 5, which made the three names a user types public. Supersedes nothing.

## Context

`playlist-skill/.claude-plugin/plugin.json` said `"version": "0.1.0"` from the day the skill was published, and nothing ever changed it. After PR 16 and PR 20 were merged, `claude plugin update mezcla@mezcla` answered that the plugin was already at the latest version (0.1.0), and the owner got the new code only by uninstalling the plugin and installing it again.

That is Claude Code doing what its documentation says (`code.claude.com/docs/en/plugins/loading.md`, "How Claude Code computes the version", read on 2026-12-05 with Claude Code 2.1.337). A plugin's version is the `version` of its manifest; when the manifest has none, the `version` of its entry in the marketplace file; when neither has one, it comes from where the plugin was installed from, and for "a relative path inside a Git-hosted marketplace", which is what `./playlist-skill` in this repository's marketplace file is, that is the commit. An update computes the version again and leaves the installed copy alone when it is the one on record. The page on publishing gives the two ways out in one sentence: "Either increment `version` on every release, or omit it in a git-hosted marketplace so Claude Code uses the commit SHA instead."

This repository has no releases. A change reaches users when its PR is merged to `main`, which is what installing from GitHub reads (ADR 5), and tickets are worked in parallel by sessions that do not see each other.

## Decision

- **Neither manifest names a version.** The field is removed from `plugin.json`, and the plugin's entry in `.claude-plugin/marketplace.json`, which never had one, stays without. The version of an install is then the commit it was made at, which Claude Code shows as its first twelve characters, and every merge to `main` is a new version with nothing for a PR to do.
- **A test holds both manifests to it.** `playlist-skill/manifests.test.ts` fails when `version` is in the plugin's manifest or in its marketplace entry. A version put back by habit, or by a tool that fills one in, would bring the fault back without anything looking wrong: the manifests would still validate.
- **`claude plugin validate` is run without `--strict`.** The plain command passes a manifest with no version, with a warning that suggests adding one; `--strict` turns that warning into a failure. `AGENTS.md` says so, since the warning reads like advice to follow.
- **The README says how to update**: `claude plugin marketplace update mezcla`, then `claude plugin update mezcla@mezcla`, then a new session or `/reload-plugins`. Claude Code does not update a plugin from a marketplace that is not Anthropic's by itself unless the user turns that on, so the two commands are the ordinary way.
- **Bumping the version in every PR was weighed and refused.** It needs something to refuse a PR that forgot, and that something has to compare the PR with `main`: a job with the history, where CI now checks out one commit and reads nothing else. Two tickets open at once would both write the next number and the second to merge would conflict on it, in a repository where every ticket is its own session. And it would say more than is true: the skill has no releases and no promise that a number could carry.
- **A version written by CI was refused too.** CI would have to push to `main` after each merge, where today its token can only read (`permissions: contents: read`). That is a new permission and a commit nobody reviewed on every merge, to compute what Claude Code already computes.

## Consequences

- An install that says 0.1.0 moves to the commit with the two update commands and no uninstall: the version on record differs from the one computed, which is all an update asks. It was rehearsed (see below), not seen on the owner's machine before the merge.
- Every commit on `main` is a new version, also one that changes only the docs, the tests or the tooling. The commit is the repository's, not the plugin folder's. An update then copies the same skill again under a new name; Claude Code removes the old copy after 14 days.
- A version is twelve characters of a commit and says nothing about order or size of change. Whoever wants to know what an install holds looks the commit up in the repository's history. There is no number to put in a bug report but that one, and it is exact.
- Nothing can be pinned to a release, because there is none. A user who wants to stay on a commit does not run the update commands. If the skill ever needs releases (a change that breaks existing setups, a listing in a directory that requires a version), that is a new decision that supersedes this one, and it has to bring what makes the number move.
- Submitting the plugin to Anthropic's plugin directory is not possible as it is, for this and for reasons that were already there (no license, no icon). Nobody has asked for it.
- What was verified is a rehearsal, with Claude Code 2.1.337, a throwaway copy of this repository added as a marketplace from a folder, and a temporary `CLAUDE_CONFIG_DIR`: with the version kept, a new commit left the install at 0.1.0; with it removed, the update moved the install from 0.1.0 to the commit, then to each later commit, inside the plugin's folder and outside it, and said "already at the latest version" when there was none. A marketplace added from GitHub is a different source to Claude Code than one added from a folder; the documentation gives both the same rule, and only the owner can see it hold, after the merge, on the machine where the plugin is installed.
