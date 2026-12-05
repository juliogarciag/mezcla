#!/bin/zsh
# The same rehearsal with the marketplace added from a git remote, not a folder: a bare repository
# behind a made-up https address that a temporary git config rewrites to a path on this machine.
# Nothing leaves the machine, and CLAUDE_CONFIG_DIR is temporary. Usage: rehearse-git-remote.sh <worktree>
set -u
W=$1
R=$(mktemp -d); export CLAUDE_CONFIG_DIR=$R/config; mkdir -p $R/config $R/repo
export GIT_CONFIG_GLOBAL=$R/gitconfig
git config --file $R/gitconfig url."file://$R/remote.git".insteadOf https://example.invalid/mezcla.git
git config --file $R/gitconfig user.name rehearsal; git config --file $R/gitconfig user.email rehearsal@example.invalid
g(){ git -C $R/repo "$@"; }
record(){ grep -E '"(version|gitCommitSha)"' $CLAUDE_CONFIG_DIR/plugins/installed_plugins.json | tail -2; }
update(){ echo '$ claude plugin marketplace update mezcla'; claude plugin marketplace update mezcla 2>&1 | tail -1
          echo '$ claude plugin update mezcla@mezcla'; claude plugin update mezcla@mezcla 2>&1 | tail -1; echo 'on record:'; record; }
step(){ echo; echo "== $1"; }
cd $R
step "0. the temporary config knows no mezcla"
claude plugin marketplace list 2>&1 | grep -c mezcla
step "1. the repository as on main (version 0.1.0), pushed to the remote, installed from it"
git init -q --bare -b main $R/remote.git
git -C $W archive origin/main .claude-plugin playlist-skill | tar -x -C $R/repo
g init -q -b main; g add -A; g commit -qm "as on main"; g remote add origin $R/remote.git; g push -q origin main; g log --oneline -1
echo '$ claude plugin marketplace add https://example.invalid/mezcla.git'
claude plugin marketplace add https://example.invalid/mezcla.git 2>&1 | tail -1
grep -o '"source": "[a-z]*"' $CLAUDE_CONFIG_DIR/plugins/known_marketplaces.json
claude plugin install mezcla@mezcla 2>&1 | tail -1; record
step "2. this branch's manifests (no version) and a skill change, pushed; the plugin update command alone"
cp $W/playlist-skill/.claude-plugin/plugin.json repo/playlist-skill/.claude-plugin/plugin.json; cp $W/.claude-plugin/marketplace.json repo/.claude-plugin/marketplace.json
echo "<!-- REHEARSAL-A -->" >> repo/playlist-skill/skills/playlist/SKILL.md; g commit -qam "version removed"; g push -q origin main; g log --oneline -1
echo '$ claude plugin update mezcla@mezcla'; claude plugin update mezcla@mezcla 2>&1 | tail -1
step "3. both commands, in the README's order"
update
step "4. a later commit outside playlist-skill/, pushed"
echo x > repo/OUTSIDE.md; g add -A; g commit -qm "change outside the plugin"; g push -q origin main; g log --oneline -1; update
step "5. nothing new"
update
step "6. what each installed copy holds (marker A from step 2)"
for d in $CLAUDE_CONFIG_DIR/plugins/cache/mezcla/mezcla/*; do echo "$(basename $d): A=$(grep -c REHEARSAL-A $d/skills/playlist/SKILL.md)"; done
echo '$ claude plugin list'; claude plugin list 2>&1 | grep -A2 "mezcla@mezcla" | sed "s#$R#<temporary>#"
rm -rf $R
