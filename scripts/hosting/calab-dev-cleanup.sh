#!/bin/bash
# Removes files of old builds from the dev site (dev.calab.miniscope.org).
#
# The deploy key may not delete, so every deploy of main adds its new hashed
# assets next to the old ones. Each deploy also uploads `.files`, the list of
# every file in that build. This script deletes the files that are not on that
# list and are older than KEEP_DAYS, then the folders left empty. The age limit
# keeps the chunks of a recent build loadable for a tab opened before the
# newest deploy. Without `.files` it deletes nothing.
#
# Installed on the server by setup-dev-site.sh and run weekly as calab-deploy
# by calab-dev-cleanup.timer. Usage: calab-dev-cleanup.sh [dev folder]
set -euo pipefail

root="${1:-/srv/calab/releases/dev}"
keep_days="${KEEP_DAYS:-7}"
manifest="$root/.files"

if [ ! -f "$manifest" ]; then
  echo "calab-dev-cleanup: $manifest missing; nothing removed"
  exit 0
fi

cd "$root"
current=$(mktemp)
old=$(mktemp)
trap 'rm -f "$current" "$old"' EXIT
LC_ALL=C sort -u "$manifest" > "$current"
find . -type f -mtime +"$keep_days" ! -path ./.files | sed 's|^\./||' | LC_ALL=C sort > "$old"

removed=0
while IFS= read -r f; do
  rm -f -- "$f"
  removed=$((removed + 1))
done < <(LC_ALL=C comm -23 "$old" "$current")

find . -mindepth 1 -type d -empty -delete
echo "calab-dev-cleanup: removed $removed files older than $keep_days days that the current build does not use"
