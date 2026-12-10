#!/usr/bin/env bash
# Install one Playwright browser and the OS packages it needs on a CI runner
# (Debian/Ubuntu with passwordless sudo and GNU `timeout`; run `npm ci` first).
#
# Exits 0 only when both are installed. An attempt that fails or runs past its
# time limit is retried, so one bad apt index or one stalled download does not
# fail the job. Each attempt refreshes the apt index (`install-deps` runs
# `apt-get update` itself).
#
# Usage: ./scripts/install-playwright-browser.sh <chromium|firefox|webkit>
set -uo pipefail

readonly MAX_ATTEMPTS=3
# Time limit of one attempt (OS packages plus browser download), in seconds.
readonly ATTEMPT_SECONDS=300
# Seconds between SIGTERM and SIGKILL when an attempt runs past its limit.
readonly KILL_GRACE_SECONDS=10
# Pause before the next attempt, in seconds.
readonly RETRY_WAIT_SECONDS=15

browser="${1:?usage: $0 <chromium|firefox|webkit>}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLAYWRIGHT="$ROOT/node_modules/.bin/playwright"

# One attempt. Returns non-zero if a step fails, or 124 if the attempt runs
# past ATTEMPT_SECONDS.
install_once() {
  local deadline=$((SECONDS + ATTEMPT_SECONDS))

  # `timeout` runs as root here: apt runs as root, and a `timeout` of the
  # runner user cannot signal it, so a stalled apt would keep the dpkg lock and
  # fail every later attempt. `env PATH` keeps the Node of setup-node, which
  # sudo's secure_path drops.
  sudo env "PATH=$PATH" timeout -k "$KILL_GRACE_SECONDS" "$ATTEMPT_SECONDS" \
    "$PLAYWRIGHT" install-deps "$browser" || return

  local left=$((deadline - SECONDS))
  ((left > 0)) || return 124
  # As the runner user, so the browser lands in its ~/.cache/ms-playwright.
  timeout -k "$KILL_GRACE_SECONDS" "$left" "$PLAYWRIGHT" install "$browser"
}

for ((attempt = 1; attempt <= MAX_ATTEMPTS; attempt++)); do
  echo "Install $browser: attempt $attempt of $MAX_ATTEMPTS"
  status=0
  install_once || status=$?
  if ((status == 0)); then
    exit 0
  fi
  echo "Install $browser: attempt $attempt failed (exit $status; 124 or 137 is the time limit)"

  if ((attempt < MAX_ATTEMPTS)); then
    # An apt cut off while unpacking leaves dpkg half-configured, which the
    # next `apt-get install` refuses to work on.
    sudo timeout -k "$KILL_GRACE_SECONDS" 120 dpkg --configure -a || true
    sleep "$RETRY_WAIT_SECONDS"
  fi
done

echo "::error::Install $browser failed after $MAX_ATTEMPTS attempts"
exit 1
