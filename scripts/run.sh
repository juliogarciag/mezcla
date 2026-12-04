#!/bin/zsh
# Runs every item of ticket #1's verification checklist, in order, and writes proof/.
# Ports: 5301 for the development build, 5302 for the production build (5201 is the human's).
set -u
cd "$(git rev-parse --show-toplevel)"
HERE=.scratch/1-remix-workers-d1-browser-js
PROOF=$HERE/proof
rm -rf $PROOF && mkdir -p $PROOF
LOG=$PROOF/checklist.txt
stop_port() { lsof -ti tcp:$1 | xargs -r kill; sleep 2 }
note() { echo "\n===== $1 =====" | tee -a $LOG }
wait_for() { for i in {1..60}; do curl -s -o /dev/null $1 && return 0; sleep 1; done; echo "server at $1 never came up" | tee -a $LOG; return 1 }

stop_port 5301; stop_port 5302
note "1. pnpm install && pnpm check"
(pnpm install --frozen-lockfile && pnpm check) > $PROOF/1-check.txt 2>&1; echo "exit code: $?" | tee -a $LOG
grep -E "Tests |Test Files |Already up to date|All matched files" $PROOF/1-check.txt | tee -a $LOG

note "2. pnpm db:migrate on a fresh local D1 (.wrangler/state deleted first)"
rm -rf .wrangler/state
CI=1 pnpm db:migrate > $PROOF/2-migrate.txt 2>&1; echo "exit code: $?" | tee -a $LOG
grep -E "commands executed|0001_create_sessions" $PROOF/2-migrate.txt | tee -a $LOG
pnpm wrangler d1 execute mezcla --local --command "select name from sqlite_master where type in ('table','index') and name like 'sessions%' order by name" 2>&1 | grep -E "sessions" | tee -a $LOG

note "3-5. pnpm dev (development build) driven in a real browser"
PORT=5301 pnpm dev > $PROOF/dev-server.log 2>&1 &
DEV_PID=$!
wait_for http://localhost:5301/
BASE_URL=http://localhost:5301 node $HERE/verify.mjs | tee -a $LOG
echo "exit code: ${pipestatus[1]}" | tee -a $LOG
mv $PROOF/results.txt $PROOF/3-development-results.txt

note "4. the session row, read back with wrangler d1 execute --local"
pnpm wrangler d1 execute mezcla --local --command "select id, data, expires_at, created_at, updated_at from sessions" 2>&1 | grep -v "^$" | tail -12 | tee -a $LOG
stop_port 5301

note "5. a cross-site POST is refused (router tests)"
pnpm vitest run app/router.test.ts -t "refuses a POST" --reporter=verbose 2>&1 | grep -E "✓|✗|×|Tests " | tee -a $LOG

note "6a. wrangler deploy --dry-run: __app in the production output"
rm -rf $HERE/dry-run
pnpm wrangler deploy --dry-run --outdir $HERE/dry-run 2>&1 | grep -E "custom build\] Built|dry-run|Total Upload" | tee -a $LOG
echo "files searched:" | tee -a $LOG
(ls $HERE/dry-run/worker.js; find dist/browser -type f) | tee -a $LOG
echo "occurrences of __app in them: $(cat $HERE/dry-run/worker.js $(find dist/browser -type f) | grep -c '__app')" | tee -a $LOG
MEZCLA_BUILD=development node tools/build-browser.js > /dev/null
echo "for comparison, occurrences of __app in the development bundle: $(cat $(find dist/browser -type f -name '*.js') | grep -c '__app')" | tee -a $LOG

note "6b. the production bundle in a real browser"
pnpm wrangler dev --port 5302 > $PROOF/production-server.log 2>&1 &
PROD_PID=$!
wait_for http://localhost:5302/
BASE_URL=http://localhost:5302 node $HERE/verify-production.mjs | tee -a $LOG
echo "exit code: ${pipestatus[1]}" | tee -a $LOG
mv $PROOF/results.txt $PROOF/6-production-results.txt
stop_port 5302
rm -rf $HERE/dry-run
