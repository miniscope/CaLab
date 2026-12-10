#!/bin/bash
# Removes files of old builds from the dev site (dev.calab.miniscope.org).
#
# The deploy key may not delete, so every deploy of main adds its new hashed
# assets next to the old ones. Each deploy also uploads `.files`, the list of
# every file in that build: one path per line, relative to the dev folder. This
# script deletes the files that are not on that list and are older than
# KEEP_DAYS, then the folders left empty. The age limit keeps the chunks of a
# recent build loadable for a tab opened before the newest deploy. Without
# `.files` it deletes nothing.
#
# Everything in the dev folder, `.files` included, is written with the deploy
# key and is untrusted here. Whatever the folder holds:
# - Only regular files that physically lie in the dev folder are removed.
#   Symlinks are never followed and never removed.
# - Paths stay NUL-terminated from find to rm, so a newline in a file or folder
#   name cannot turn into a second path.
# - `.files` can only keep files, never name one to delete. Its lines that are
#   absolute or have a `..` segment are ignored.
#
# Needs GNU sort and comm (`-z`).
#
# Installed on the server by setup-dev-site.sh and run weekly as calab-deploy
# by calab-dev-cleanup.timer. Usage: calab-dev-cleanup.sh [dev folder]
set -euo pipefail

root="${1:-/srv/calab/releases/dev}"
keep_days="${KEEP_DAYS:-7}"
manifest="$root/.files"

if ! [[ "$keep_days" =~ ^[0-9]+$ ]]; then
  echo "calab-dev-cleanup: KEEP_DAYS must be a whole number of days, not '$keep_days'" >&2
  exit 1
fi

if [ -L "$manifest" ]; then
  echo "calab-dev-cleanup: $manifest is a symlink; nothing removed" >&2
  exit 0
fi
if [ ! -f "$manifest" ]; then
  echo "calab-dev-cleanup: $manifest missing; nothing removed"
  exit 0
fi

cd -P -- "$root"
# Physical path of the dev folder: the folder of every file removed is checked
# against it.
root_real="$PWD"

current=$(mktemp)
old=$(mktemp)
stale=$(mktemp)
trap 'rm -f "$current" "$old" "$stale"' EXIT

# The three lists hold NUL-terminated paths in the form find prints (./a/b),
# sorted bytewise so comm can compare them.
ignored=0
while IFS= read -r line || [ -n "$line" ]; do
  [ -n "$line" ] || continue
  case "/$line/" in
    //* | */../*)
      ignored=$((ignored + 1))
      continue
      ;;
  esac
  printf './%s\0' "$line"
done < .files > "$current"
LC_ALL=C sort -z -u -o "$current" "$current"

find -P . -type f -mtime +"$keep_days" ! -path ./.files -print0 | LC_ALL=C sort -z > "$old"
LC_ALL=C comm -z -23 "$old" "$current" > "$stale"

removed=0
while IFS= read -r -d '' f; do
  # rm gets a bare file name from inside the file's folder, and only once that
  # folder's physical path lies in the dev folder: a symlink anywhere in the
  # path cannot lead rm out of it.
  dir="${f%/*}"
  name="${f##*/}"
  if [[ "$f" == ./* && "/$f/" != */../* ]] &&
    cd -P -- "$dir" 2> /dev/null &&
    [[ "$PWD" == "$root_real" || "$PWD" == "$root_real"/* ]] &&
    [ -f "./$name" ] && [ ! -L "./$name" ]; then
    rm -f -- "./$name"
    removed=$((removed + 1))
  else
    printf 'calab-dev-cleanup: not a regular file in %s, left in place: %q\n' "$root_real" "$f" >&2
  fi
  cd -- "$root_real"
done < "$stale"

find -P . -mindepth 1 -type d -empty -delete

if [ "$ignored" -gt 0 ]; then
  echo "calab-dev-cleanup: ignored $ignored lines of $manifest that are absolute or have a '..' segment" >&2
fi
echo "calab-dev-cleanup: removed $removed files older than $keep_days days that the current build does not use"
