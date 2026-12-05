#!/bin/sh
# Ticket 15: preview.mjs as a dry run. No key, no sign-in, no request: the config folder is a
# temporary one that the script must leave untouched, and the browser is not opened.
set -u
here=$(cd "$(dirname "$0")" && pwd)
script="$here/../../playlist-skill/skills/playlist/scripts/preview.mjs"
config=$(mktemp -d)/mezcla
fails=0
check() { if eval "$2"; then echo "PASS  $1"; else echo "FAIL  $1"; fails=$((fails+1)); fi; }

out=$(MEZCLA_CONFIG_DIR="$config" node "$script" --no-open < "$here/fixture.json" 2>"$here/stderr.txt"); code=$?
echo "$out" > "$here/stdout.json"
page=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).pagePath)' "$here/stdout.json")
cp "$page" "$here/preview.html"
real_tmp=$(node -e 'console.log(require("fs").realpathSync(require("os").tmpdir()))')

check "exits 0 with nothing on stderr" '[ $code -eq 0 ] && [ ! -s "$here/stderr.txt" ]'
check "prints songCount 5, clipCount 2, isOpened false" 'grep -q "\"songCount\": 5" "$here/stdout.json" && grep -q "\"clipCount\": 2" "$here/stdout.json" && grep -q "\"isOpened\": false" "$here/stdout.json"'
check "the page is where it says, under the temporary folder" '[ -f "$page" ] && case "$page" in "$real_tmp"/mezcla-preview-*/preview.html) true;; *) false;; esac'
check "the page is outside the repository and the config folder" 'case "$page" in "$(cd "$here/../.." && pwd -P)"/*|"$config"/*) false;; *) true;; esac'
check "the page is readable by the user only" '[ "$(stat -f %Lp "$page")" = 600 ]'
check "the config folder was not created" '[ ! -e "$config" ]'
check "five songs are listed" '[ "$(grep -c "<li class=\"song" "$page")" -eq 5 ]'
check "two clips, three links, no cover, the one differing match says what was asked for" '[ "$(grep -o "<audio" "$page" | wc -l)" -eq 2 ] && [ "$(grep -o "<a href" "$page" | wc -l)" -eq 3 ] && ! grep -q "<img" "$page" && [ "$(grep -c "Asked for: Under Pressure by Queen" "$page")" -eq 1 ]'
check "the miss and the songs without a clip say so" 'grep -q "No match in Apple Music" "$page" && [ "$(grep -o "No clip for this song" "$page" | wc -l)" -eq 2 ]'
check "markup in the name and a title is text" 'grep -q "&lt;script&gt;alert(&#39;name&#39;)&lt;/script&gt;" "$page" && grep -q "&lt;img src=x onerror=alert(1)&gt;" "$page" && [ "$(grep -o "<script" "$page" | wc -l)" -eq 1 ]'
check "no address that is not https on Apple reaches the page" '! grep -q "evil.example\|javascript:\|http://" "$page"'
check "no word of a key or a token" '! grep -qi "token\|team id\|key id\|bearer" "$page"'

bad=$(MEZCLA_CONFIG_DIR="$config" node "$script" --no-open "$here/fixture.json" < "$here/fixture.json" 2>&1); badcode=$?
check "a path on the command line is refused, even with a good list piped in" '[ $badcode -eq 1 ] && [ "$bad" = "preview.mjs takes one option, --no-open: the list goes on standard input." ]'
link=$(mktemp -d); mkdir -p "$link/real/tmp"; ln -s "$link/real" "$link/config"
linked=$(TMPDIR="$link/real/tmp" MEZCLA_CONFIG_DIR="$link/config" node "$script" --no-open < "$here/fixture.json" 2>&1); linkedcode=$?
check "a TMPDIR inside a config folder reached through a link is refused" '[ $linkedcode -eq 1 ] && echo "$linked" | grep -q "Set TMPDIR to another folder" && [ -z "$(ls "$link/real/tmp")" ]'
nowhere=$(TMPDIR="$link/nowhere" MEZCLA_CONFIG_DIR="$config" node "$script" --no-open < "$here/fixture.json" 2>&1); nowherecode=$?
check "a TMPDIR that is not there fails in words" '[ $nowherecode -eq 1 ] && echo "$nowhere" | grep -q "cannot be found. Set TMPDIR to another folder."'
inside=$(TMPDIR="$here/../../playlist-skill" MEZCLA_CONFIG_DIR="$config" node "$script" --no-open < "$here/fixture.json" 2>&1); insidecode=$?
check "a TMPDIR inside the skill is refused and nothing is written there" '[ $insidecode -eq 1 ] && echo "$inside" | grep -q "Set TMPDIR to another folder" && [ -z "$(find "$here/../../playlist-skill" -name "mezcla-preview-*")" ]'
echo "$fails failed"
exit $fails
