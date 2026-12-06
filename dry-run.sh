#!/bin/sh
# A dry run of add.mjs: a temporary config folder with no key and no sign-in, so nothing reaches Apple.
set -u
MEZCLA_CONFIG_DIR="$(mktemp -d)/mezcla"; export MEZCLA_CONFIG_DIR
ADD=playlist-skill/skills/playlist/scripts/add.mjs
run() {
  echo "\$ echo '$1' | node add.mjs $2"
  printf '%s' "$1" | node "$ADD" $2 2>&1 | sed "s#$MEZCLA_CONFIG_DIR#<temporary config folder>#g"
  echo
}
run 'nope' ''
run '{ "trackIds": ["1"] }' ''
run '{ "playlistId": "p.a/../../x", "trackIds": ["1"] }' ''
run '{ "playlistId": "p.abc", "name": "Sunday", "trackIds": ["1"] }' ''
run '{ "name": "Sunday", "trackIds": ["../etc"] }' ''
run '{ "name": "Sunday", "trackIds": [] }' "$ADD"
echo "files in the config folder after six runs with input that is wrong: $(ls "$MEZCLA_CONFIG_DIR" 2>/dev/null | wc -l | tr -d ' ')"
echo
echo "# Input that is right, with no config: it stops at the config and reaches nothing."
run '{ "playlistId": "p.abc", "trackIds": ["1440818839"] }' ''
run '{ "name": "Sunday, slowly", "trackIds": ["1440818839"] }' ''
