#!/bin/bash
# Makes the app folder in CaLab URLs case-insensitive on calab.miniscope.org and
# dev.calab.miniscope.org: /cabana/, /CABANA/v2.25.0/ and /cabana/V2.25.0/ answer
# with a 308 redirect to the canonical /CaBaNA/... URL. Run on the server as root
# (sudo). Safe to run again; run it again after a release adds an app.
#
# Usage: sudo bash setup-case-redirects.sh
#
# The app list is every folder in releases/latest and releases/dev. The script
# writes the snippet (calab_paths) between its BEGIN/END markers in the
# Caddyfile, before the calab.miniscope.org site, and imports it in both CaLab
# sites. It backs the Caddyfile up first, validates and reloads Caddy, and
# restores the backup if validation fails.
set -euo pipefail

caddyfile=/srv/caddy/Caddyfile
releases=/srv/calab/releases
begin='# BEGIN calab_paths (scripts/hosting/setup-case-redirects.sh)'
end='# END calab_paths'

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
grep -q '^calab\.miniscope\.org {' "$caddyfile" || { echo "No calab.miniscope.org site in $caddyfile." >&2; exit 1; }

apps="$(for d in "$releases"/latest/*/ "$releases"/dev/*/; do [ -d "$d" ] && basename "$d"; done | sort -u)"
[ -n "$apps" ] || { echo "No app folders in $releases/latest or $releases/dev." >&2; exit 1; }

while IFS= read -r app; do
  [[ "$app" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "Unexpected folder name: $app" >&2; exit 1; }
done <<< "$apps"

snippet="$(mktemp)"
trap 'rm -f "$snippet" "$snippet.new"' EXIT
{
  echo "$begin"
  echo '# The app folders are mixed case (CaTune). Any other casing of the app segment,'
  echo '# or an upper-case V in /<App>/V<version>/, redirects to the canonical URL.'
  echo '(calab_paths) {'
  # Only known app names: the target must start with /<App>/, never with a
  # segment a browser could read as another host (/\\host).
  echo "	@calabUpperV path_regexp calabv ^/((?i:$(paste -sd'|' - <<< "$apps")))/V([0-9][^/]*)(.*)\$"
  echo '	redir @calabUpperV /{re.calabv.1}/v{re.calabv.2}{re.calabv.3}{?query} 308'
  echo '	map {path} {calab_canon} {'
  echo '		default {path}'
  while IFS= read -r app; do
    printf '\t\t~^/(?i:%s)(/.*)?$ /%s${1}\n' "$app" "$app"
  done <<< "$apps"
  echo '	}'
  echo '	@calabCase expression `{calab_canon} != {path}`'
  echo '	redir @calabCase {calab_canon}{?query} 308'
  echo '}'
  echo "$end"
  echo
} > "$snippet"

# Drop an earlier copy of the snippet, insert the new one before the CaLab site,
# and import it right after "import block_attackers" in both CaLab sites.
awk -v begin="$begin" -v end="$end" -v snippet="$snippet" '
  $0 == begin { skip = 1; next }
  skip && $0 == end { skip = 0; dropblank = 1; next }
  skip { next }
  dropblank && $0 == "" { dropblank = 0; next }
  { dropblank = 0 }
  /^# CaLab \(calab\.miniscope\.org\)/ && !done { while ((getline l < snippet) > 0) print l; done = 1 }
  /^calab\.miniscope\.org \{/ && !done { while ((getline l < snippet) > 0) print l; done = 1 }
  /^(dev\.)?calab\.miniscope\.org \{/ { site = 1 }
  site && /^\timport calab_paths$/ { next }
  site && /^\}/ { site = 0 }
  { print }
  site && /^\timport block_attackers$/ { print "\timport calab_paths" }
' "$caddyfile" > "$snippet.new"

if cmp -s "$snippet.new" "$caddyfile"; then
  echo "Caddyfile already up to date (apps: $(echo $apps))."
  exit 0
fi

backup="$caddyfile.bak.pre-case-$(date -u +%Y%m%d_%H%M%S)"
cp -p "$caddyfile" "$backup"
# Write in place: the Caddyfile is bind-mounted as a single file, so it must
# keep its inode.
cat "$snippet.new" > "$caddyfile"
if ! docker exec caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
  cat "$backup" > "$caddyfile"
  echo "Caddyfile did not validate; restored $backup." >&2
  exit 1
fi
docker exec caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
echo "Caddy reloaded with case-insensitive app paths for: $(echo $apps) (backup: $backup)."
