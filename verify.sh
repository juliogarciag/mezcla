#!/bin/bash
# Ticket 17's dry run: preview.mjs as a session runs it, but for the browser and for Apple.
# A temporary config folder and temporary folder, any free port, an idle time of 6 seconds.
# Run from the worktree's root: bash .scratch/17-live-preview-page/verify.sh
set -u
S=playlist-skill/skills/playlist/scripts
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/mezcla-verify-17.XXXXXX")
export MEZCLA_CONFIG_DIR=$ROOT/config TMPDIR=$ROOT/tmp
mkdir -p "$TMPDIR"
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1: expected '$3', got '$2'"; fail=$((fail+1)); fi; }
field() { node -e "let t='';process.stdin.on('data',c=>t+=c).on('end',()=>{try{console.log(JSON.parse(t)['$1'])}catch{console.log('not JSON: '+t)}})"; }
serverCount() { pgrep -f "$S/preview-server.mjs" | wc -l | tr -d ' '; }

FIRST='{"name":"Sunday, slowly","songs":[{"title":"Halo","artist":"Beyoncé","match":{"id":"1","title":"Halo <b>","artist":"Beyoncé","previewUrl":"https://audio-ssl.itunes.apple.com/a/halo.m4a"}},{"title":"Missing","artist":"Nobody","match":null}]}'
SECOND='{"name":"Sunday, revised","songs":[{"title":"Missing","artist":"Nobody","match":null},{"title":"Halo","artist":"Beyoncé","match":{"id":"1","title":"Halo <b>","artist":"Beyoncé","previewUrl":"https://audio-ssl.itunes.apple.com/a/halo.m4a"}},{"title":"New","artist":"Somebody","match":{"id":"2","title":"New","artist":"Somebody","previewUrl":"https://evil.example/clip.m4a"}}]}'
before=$(serverCount)

echo "--- 1. start: no server runs"
out=$(echo "$FIRST" | node $S/preview.mjs --no-open --port 0 --idle-seconds 6); echo "$out"
check "the first run starts the server" "$(echo "$out" | field isStarted)" true
check "it opens nothing with --no-open" "$(echo "$out" | field isOpened)" false
URL=$(echo "$out" | field pageUrl)
check "one server process runs after the command ended" "$(( $(serverCount) - before ))" 1
check "the config folder was not created" "$([ -e "$MEZCLA_CONFIG_DIR" ] && echo there || echo absent)" absent
RECORD_DIR=$(echo "$TMPDIR"/mezcla-preview-*)
check "the record's folder is the user's only" "$(stat -f %Lp "$RECORD_DIR")" 700
check "the record is the user's only" "$(stat -f %Lp "$RECORD_DIR/server.json")" 600
check "the page is served" "$(curl -s -o /dev/null -w '%{http_code}' "$URL")" 200

echo "--- 2. the page's state, as a page reads it"
curl -s -m 1 "${URL}events" | sed -n 3,4p | cut -c1-200
check "the stream carries the first list" "$(curl -s -m 1 "${URL}events" | grep -c '"name":"Sunday, slowly"')" 1

echo "--- 3. a second list: the same server takes it"
out=$(echo "$SECOND" | node $S/preview.mjs --no-open --port 0 --idle-seconds 6); echo "$out"
check "the second run starts nothing" "$(echo "$out" | field isStarted)" false
check "the page is at the same address" "$(echo "$out" | field pageUrl)" "$URL"
check "still one server process" "$(( $(serverCount) - before ))" 1
stream=$(curl -s -m 1 "${URL}events")
check "the stream carries the second list" "$(echo "$stream" | grep -c '"name":"Sunday, revised"')" 1
check "an address that is not Apple's did not reach the page" "$(echo "$stream" | grep -c 'evil.example')" 0
check "a title is sent as text, not encoded twice" "$(echo "$stream" | grep -c '"title":"Halo <b>"')" 1

echo "--- 4. what the server refuses"
check "a list without the key" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d "$FIRST" "${URL}list")" 403
check "its state without the key" "$(curl -s -o /dev/null -w '%{http_code}' "${URL}state")" 403
check "a stop without the key" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "${URL}stop")" 403
PORT=$(echo "$URL" | sed 's/[^0-9]//g')
check "the stream for a page of another site" "$(curl -s -o /dev/null -m 2 -w '%{http_code}' -H 'Origin: https://evil.example' "${URL}events")" 403
check "a list with the old way of sending a key" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'x-mezcla-preview-key: anything' -d "$FIRST" "${URL}list")" 403
check "a port below 1024 is refused" "$(echo "$FIRST" | node $S/preview.mjs --no-open --port 80 2>&1 >/dev/null | grep -c 'preview.mjs takes')" 1
check "the sign-in port is refused" "$(echo "$FIRST" | node $S/preview.mjs --no-open --port 8791 2>&1 >/dev/null | grep -c 'preview.mjs takes')" 1
check "a wait longer than 30 minutes is refused" "$(echo "$FIRST" | node $S/preview.mjs --no-open --port 0 --idle-seconds 1801 2>&1 >/dev/null | grep -c 'preview.mjs takes')" 1
check "another host name that leads here" "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: evil.example' "http://127.0.0.1:$PORT/")" 403
check "the list is still the second one" "$(curl -s -m 1 "${URL}events" | grep -c '"name":"Sunday, revised"')" 1
check "no output of the script held the key" "$(echo "$out" | grep -c "$(node -e "console.log(JSON.parse(require('fs').readFileSync('$RECORD_DIR/server.json','utf8')).key)")")" 0

echo "--- 5. idle: no list for 6 seconds, and the server stops by itself"
sleep 9
check "no server process is left" "$(( $(serverCount) - before ))" 0
check "nothing answers at the page's address" "$(curl -s -o /dev/null -w '%{http_code}' -m 2 "$URL")" 000

echo "--- 6. the next list starts it again, and says so"
out=$(echo "$FIRST" | node $S/preview.mjs --no-open --port 0 --idle-seconds 6); echo "$out"
check "the run after the idle stop starts the server" "$(echo "$out" | field isStarted)" true

echo "--- 7. stop"
out=$(node $S/preview.mjs --stop); echo "$out"
check "--stop stops it" "$(echo "$out" | field isStopped)" true
sleep 1
check "no server process is left" "$(( $(serverCount) - before ))" 0
check "a second --stop finds none" "$(node $S/preview.mjs --stop | field isStopped)" false

echo
echo "$pass passed, $fail failed"
rm -rf "$ROOT"
[ "$fail" = 0 ]
