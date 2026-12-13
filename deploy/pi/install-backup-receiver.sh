#!/bin/bash
# Install (or update) the dev puzzle-backup receiver on the Pi. Idempotent.
# From the Mac:
#   scp deploy/pi/backup_receiver.py deploy/pi/resound-backup.service \
#       deploy/pi/nginx-resound-backup.conf deploy/pi/install-backup-receiver.sh hugopi:/tmp/
#   ssh hugopi bash /tmp/install-backup-receiver.sh
set -euo pipefail
NAME=hugopi.resound-backup
# The Pi's own LAN address and subnet, read here so the repo holds neither
DEV=$(ip -4 route show default | awk '{print $5; exit}')
IP=$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')
SUBNET=$(ip -4 route show dev "$DEV" proto kernel scope link | awk '{print $1; exit}')
[[ "$IP" =~ ^[0-9.]+$ && "$SUBNET" =~ ^[0-9.]+/[0-9]+$ ]] || { echo "no LAN address or subnet found" >&2; exit 1; }
sed -i "s#__LAN_SUBNET__#$SUBNET#" /tmp/nginx-resound-backup.conf

mkdir -p ~/resound/backups
install -m 755 /tmp/backup_receiver.py ~/resound/backup_receiver.py

sudo install -m 644 /tmp/resound-backup.service /etc/systemd/system/resound-backup.service
sudo systemctl daemon-reload
sudo systemctl enable resound-backup.service
sudo systemctl restart resound-backup.service

sudo install -m 644 /tmp/nginx-resound-backup.conf /etc/nginx/sites-available/resound-backup
sudo ln -sf /etc/nginx/sites-available/resound-backup /etc/nginx/sites-enabled/resound-backup
sudo nginx -t
sudo systemctl reload nginx

# Pi-hole local DNS record (dns.hosts), added once
new=$(python3 - "$IP $NAME" <<'PY'
import json, sys, tomllib
with open('/etc/pihole/pihole.toml', 'rb') as f:
    hosts = tomllib.load(f)['dns']['hosts']
name = sys.argv[1].split()[1]
print('' if any(name in h.split()[1:] for h in hosts) else json.dumps(hosts + [sys.argv[1]]))
PY
)
if [ -n "$new" ]; then sudo pihole-FTL --config dns.hosts "$new" >/dev/null; fi

sleep 1
systemctl is-active resound-backup.service
curl -s http://127.0.0.1:5011/status; echo
dig +short "$NAME" @127.0.0.1
rm -f /tmp/backup_receiver.py /tmp/resound-backup.service /tmp/nginx-resound-backup.conf /tmp/install-backup-receiver.sh
echo installed
