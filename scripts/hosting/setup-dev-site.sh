#!/bin/bash
# One-time server setup for dev.calab.miniscope.org. Run on the server as root
# (sudo), next to calab-dev-cleanup.sh. Safe to run again.
#
# Usage: sudo bash setup-dev-site.sh <dev deploy public key file>
#
# 1. Creates /srv/calab/releases/dev, owned by calab-deploy, where the
#    deploy-dev workflow uploads main. Caddy already mounts /srv/calab/releases.
#    Authorises the dev deploy key for calab-deploy, forced to write-only,
#    no-delete rsync into that folder only, with symlinks munged (the release
#    key is not used). A key that is already authorised is not rewritten: if
#    its entry lacks -munge, the script prints the command that adds it.
# 2. Adds the dev.calab.miniscope.org site to the Caddyfile (after a backup),
#    validates it and reloads Caddy; restores the backup if validation fails.
#    The DNS record must exist first, or Caddy cannot get the certificate.
# 3. Installs calab-dev-cleanup and a weekly systemd timer that runs it as
#    calab-deploy.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
caddyfile=/srv/caddy/Caddyfile
dev=/srv/calab/releases/dev
# The dev key's forced command. -munge makes the receiving rsync store every
# uploaded symlink with its target prefixed by /rsyncd-munged/, so it points
# nowhere. Caddy's file_server follows symlinks and has no option to refuse
# them, so this is what keeps the key from publishing files outside the folder.
rrsync=/usr/bin/rrsync
rrsync_opts='-wo -no-del -munge'

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
[ -f "$here/calab-dev-cleanup.sh" ] || { echo "calab-dev-cleanup.sh must sit next to this script." >&2; exit 1; }
pubkey_file="${1:-}"
[ -f "$pubkey_file" ] || { echo "Usage: sudo bash $0 <dev deploy public key file>" >&2; exit 1; }
pubkey="$(head -n1 "$pubkey_file")"
[[ "$pubkey" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+ ]] || { echo "$pubkey_file is not an ssh-ed25519 public key." >&2; exit 1; }
# sshd runs the forced command as written: an rrsync without the option would
# refuse every deploy.
grep -q -- '-munge' "$rrsync" || { echo "$rrsync has no -munge option; upgrade rsync." >&2; exit 1; }

install -d -o calab-deploy -g calab-deploy -m 755 "$dev"

keys=/home/calab-deploy/.ssh/authorized_keys
key_body="$(echo "$pubkey" | cut -d' ' -f1,2)"
if ! grep -qF "$key_body" "$keys"; then
  cp -p "$keys" "$keys.bak.pre-dev-$(date -u +%Y%m%d_%H%M%S)"
  echo "command=\"$rrsync $rrsync_opts $dev\",restrict $key_body calab-dev-deploy" >> "$keys"
  echo "Dev deploy key authorised ($rrsync $rrsync_opts $dev)."
elif [[ "$(grep -F "$key_body" "$keys")" == *' -munge '* ]]; then
  echo "Dev deploy key already authorised; left as is."
else
  echo "Dev deploy key already authorised WITHOUT -munge; left as is. Its uploads can"
  echo "contain symlinks that Caddy follows. Add -munge to every rrsync entry with:"
  echo "  sudo sed -i.bak-munge -E 's#(rrsync -wo -no-del) (/)#\\1 -munge \\2#' $keys"
fi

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
