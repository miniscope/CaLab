#!/bin/bash
# One-time server setup for dev.calab.miniscope.org. Run on the server as root
# (sudo), next to calab-dev-cleanup.sh. Safe to run again.
#
# 1. Creates /srv/calab/releases/dev, owned by calab-deploy, where the
#    deploy-dev workflow uploads main. Caddy already mounts /srv/calab/releases.
# 2. Adds the dev.calab.miniscope.org site to the Caddyfile (after a backup),
#    validates it and reloads Caddy; restores the backup if validation fails.
#    The DNS record must exist first, or Caddy cannot get the certificate.
# 3. Installs calab-dev-cleanup and a weekly systemd timer that runs it as
#    calab-deploy.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
caddyfile=/srv/caddy/Caddyfile
dev=/srv/calab/releases/dev

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
[ -f "$here/calab-dev-cleanup.sh" ] || { echo "calab-dev-cleanup.sh must sit next to this script." >&2; exit 1; }

install -d -o calab-deploy -g calab-deploy -m 755 "$dev"

if grep -q '^dev\.calab\.miniscope\.org' "$caddyfile"; then
  echo "Caddyfile already has dev.calab.miniscope.org; left as is."
else
  backup="$caddyfile.bak.pre-dev-$(date -u +%Y%m%d_%H%M%S)"
  cp -p "$caddyfile" "$backup"
  # Append in place: the Caddyfile is bind-mounted as a single file, so it must
  # keep its inode.
  cat >> "$caddyfile" <<'CADDY'

# CaLab dev site: the newest commit on main, uploaded after each green CI run
# by deploy-dev.yml. Not a release; kept out of search engines.
dev.calab.miniscope.org {
	import block_attackers
	encode gzip zstd
	header X-Robots-Tag "noindex, nofollow"

	@html path *.html */
	header @html Cache-Control "no-cache"
	@assets path */assets/*
	header @assets Cache-Control "public, max-age=31536000, immutable"
	@fileList path /.files
	respond @fileList 404

	root * /srv/calab/releases/dev
	file_server
}
CADDY
  if ! docker exec caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then
    cat "$backup" > "$caddyfile"
    echo "Caddyfile did not validate; restored $backup." >&2
    exit 1
  fi
  docker exec caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
  echo "Caddy reloaded with dev.calab.miniscope.org (backup: $backup)."
fi

install -o root -g root -m 755 "$here/calab-dev-cleanup.sh" /usr/local/bin/calab-dev-cleanup

cat > /etc/systemd/system/calab-dev-cleanup.service <<'UNIT'
[Unit]
Description=Remove old dev.calab.miniscope.org build files

[Service]
Type=oneshot
User=calab-deploy
ExecStart=/usr/local/bin/calab-dev-cleanup /srv/calab/releases/dev
UNIT

cat > /etc/systemd/system/calab-dev-cleanup.timer <<'UNIT'
[Unit]
Description=Weekly cleanup of old dev.calab.miniscope.org build files

[Timer]
OnCalendar=Sun 04:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now calab-dev-cleanup.timer
systemctl list-timers calab-dev-cleanup.timer --no-pager
echo "Done. After the first deploy: https://dev.calab.miniscope.org/"
