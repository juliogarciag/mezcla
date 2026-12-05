#!/bin/sh
# Ticket 13's checks. Run from the worktree's root: sh .scratch/13-remove-web-app/verify.sh
out=.scratch/13-remove-web-app/proof
fails=0
say() { echo "$1" | tee -a "$out/results.txt"; }
: > "$out/results.txt"

(pnpm install --frozen-lockfile && pnpm check) > "$out/pnpm-check.txt" 2>&1 \
  && say "PASS pnpm install --frozen-lockfile && pnpm check" || { say "FAIL pnpm check"; fails=1; }

# One line is allowed: AGENTS.md's pointer to the history. Every tracked file but the ADRs (history, and ADR 5 which names what was removed) and the lockfile.
terms='app/|worker|wrangler|migrations|\.dev\.vars|tools/|launch\.json|remix|\bD1\b|miniflare|playwright|invite|session-storage|content security|debug handle|__app|pnpm dev|db:migrate|build:browser|pnpm release|PORT=|5200|cloudflare|@anthropic-ai|verification-template|dist/'
git ls-files | grep -vE '^docs/decisions/|^pnpm-lock.yaml$' | xargs grep -nEi "$terms" \
  | grep -v '^AGENTS.md:5:Mezcla began as a web app' > "$out/search.txt" 2>&1
if [ -s "$out/search.txt" ]; then say "REVIEW search hits: see search.txt"; else say "PASS no tracked file outside docs/decisions names anything removed"; fi

# config.jsonc and user-token.json are the user's files, outside the repository. Every path written in backticks in AGENTS.md and README.md exists.
: > "$out/paths.txt"
for doc in AGENTS.md README.md playlist-skill/README.md; do
  grep -oE '`[A-Za-z0-9_./-]+\.(mjs|ts|js|json|jsonc|md|yml|html)`' "$doc" | tr -d '`' | sort -u | grep -vE '^(config\.jsonc|user-token\.json)$' | while read -r path; do
    found=$(git ls-files | grep -cE "(^|/)$(echo "$path" | sed 's/\./\\./g')$")
    [ "$found" -gt 0 ] || echo "$doc: $path" >> "$out/paths.txt"
  done
done
if [ -s "$out/paths.txt" ]; then say "REVIEW paths named in docs that are not tracked files: see paths.txt"; else say "PASS every file named in AGENTS.md and the READMEs is tracked"; fi

claude plugin validate . > "$out/validate-marketplace.txt" 2>&1 && say "PASS claude plugin validate . (marketplace)" || { say "FAIL marketplace validate"; fails=1; }
claude plugin validate playlist-skill > "$out/validate-plugin.txt" 2>&1 && say "PASS claude plugin validate playlist-skill" || { say "FAIL plugin validate"; fails=1; }

node -e '
const m = JSON.parse(require("fs").readFileSync(".claude-plugin/marketplace.json", "utf8"));
const p = m.plugins[0];
const manifest = JSON.parse(require("fs").readFileSync(require("path").join(p.source, ".claude-plugin/plugin.json"), "utf8"));
const id = p.name + "@" + m.name;
const readme = require("fs").readFileSync("README.md", "utf8");
const ok = id === "mezcla@mezcla" && manifest.name === p.name
  && readme.includes("claude plugin marketplace add juliogarciag/mezcla")
  && readme.includes("claude plugin install " + id)
  && require("fs").existsSync(require("path").join(p.source, "skills/playlist/SKILL.md"));
console.log(JSON.stringify({ source: p.source, id, manifestName: manifest.name, ok }));
process.exit(ok ? 0 : 1);
' > "$out/marketplace.txt" 2>&1 && say "PASS marketplace resolves ./playlist-skill and the README installs mezcla@mezcla" || { say "FAIL marketplace/README"; fails=1; }

exit $fails
