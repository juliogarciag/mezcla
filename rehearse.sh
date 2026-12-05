#!/bin/zsh
# A rehearsal of `claude plugin update` with a throwaway copy of the repository as the marketplace
# and a temporary CLAUDE_CONFIG_DIR, so the plugin installed on this machine is not touched.
# Usage: rehearse.sh <worktree>
set -u
W=$1
R=$(mktemp -d); export CLAUDE_CONFIG_DIR=$R/config; mkdir -p $R/config $R/repo
g(){ git -C $R/repo -c user.name=rehearsal -c user.email=rehearsal@example.invalid "$@"; }
record(){ grep -E '"(version|gitCommitSha)"' $CLAUDE_CONFIG_DIR/plugins/installed_plugins.json | tail -2; }
update(){ echo '$ claude plugin marketplace update mezcla'; claude plugin marketplace update mezcla 2>&1 | tail -1
          echo '$ claude plugin update mezcla@mezcla'; claude plugin update mezcla@mezcla 2>&1 | tail -1; echo 'on record:'; record; }
step(){ echo; echo "== $1"; }
cd $R
step "0. the temporary config knows no mezcla"
claude plugin marketplace list 2>&1 | grep -c mezcla
step "1. the repository as on main (version 0.1.0), installed"
git -C $W archive origin/main .claude-plugin playlist-skill | tar -x -C $R/repo
g init -q -b main; g add -A; g commit -qm "as on main"; g log --oneline -1
grep '"version"' repo/playlist-skill/.claude-plugin/plugin.json
claude plugin marketplace add ./repo 2>&1 | tail -1; claude plugin install mezcla@mezcla 2>&1 | tail -1; record
step "2. a commit that changes the skill and keeps the version: the fault of issue 19"
echo "<!-- REHEARSAL-A -->" >> repo/playlist-skill/skills/playlist/SKILL.md; g commit -qam "skill change, version kept"; g log --oneline -1; update
step "3. this branch's manifests (no version), committed"
cp $W/playlist-skill/.claude-plugin/plugin.json repo/playlist-skill/.claude-plugin/plugin.json; cp $W/.claude-plugin/marketplace.json repo/.claude-plugin/marketplace.json
grep -c '"version"' repo/playlist-skill/.claude-plugin/plugin.json repo/.claude-plugin/marketplace.json
g commit -qam "version removed"; g log --oneline -1; update
step "4. a later commit inside playlist-skill/"
echo "<!-- REHEARSAL-B -->" >> repo/playlist-skill/skills/playlist/SKILL.md; g commit -qam "skill change"; g log --oneline -1; update
step "5. a later commit outside playlist-skill/"
echo x > repo/OUTSIDE.md; g add -A; g commit -qm "change outside the plugin"; g log --oneline -1; update
step "6. nothing new"
echo '$ claude plugin update mezcla@mezcla'; claude plugin update mezcla@mezcla 2>&1 | tail -1
step "7. what each installed copy holds (markers A from step 2, B from step 4)"
for d in $CLAUDE_CONFIG_DIR/plugins/cache/mezcla/mezcla/*; do echo "$(basename $d): A=$(grep -c REHEARSAL-A $d/skills/playlist/SKILL.md) B=$(grep -c REHEARSAL-B $d/skills/playlist/SKILL.md)"; done
echo '$ claude plugin list'; claude plugin list 2>&1 | grep -A1 "mezcla@mezcla"
rm -rf $R
