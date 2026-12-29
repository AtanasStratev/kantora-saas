#!/bin/bash
# Prepares an empty Ubuntu 24.04 server (docs/runbooks/server.md). Running it again changes nothing.
#   setup.sh <name of the site> <name of the panel>      as root, signed in with a key
set -euo pipefail
PUBLIC=${1:?name of the site}
PANEL=${2:?name of the panel}
export DEBIAN_FRONTEND=noninteractive
. /etc/os-release
[ "$(id -u)" = 0 ] || { echo 'Run as root.'; exit 1; }
[ "$ID $VERSION_ID" = 'ubuntu 24.04' ] || { echo "Made for Ubuntu 24.04, this is $PRETTY_NAME."; exit 1; }
# Passwords are turned off below: without a key nobody could get in again.
grep -qE '^(ssh|ecdsa|sk)-' /root/.ssh/authorized_keys || { echo 'No key for root.'; exit 1; }

apt-get update -q
apt-get upgrade -qy
# Docker comes from Ubuntu itself, so the automatic updates cover it too.
apt-get install -qy docker.io docker-compose-v2 ufw unattended-upgrades

# Containers stay up while Docker is updated.
mkdir -p /etc/docker
NEW='{ "live-restore": true, "log-driver": "local" }'
if [ "$(cat /etc/docker/daemon.json 2>/dev/null)" != "$NEW" ]; then
  echo "$NEW" > /etc/docker/daemon.json
  systemctl restart docker
fi
systemctl enable -q docker

cat > /etc/apt/apt.conf.d/60kantora <<'CONF'
APT::Periodic::Enable "1";
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "02:30";
CONF

# The first value met wins, so the name comes before the files of the provider.
cat > /etc/ssh/sshd_config.d/00-kantora.conf <<'CONF'
PermitRootLogin prohibit-password
PasswordAuthentication no
KbdInteractiveAuthentication no
MaxAuthTries 4
X11Forwarding no
AllowAgentForwarding no
AllowTcpForwarding local
CONF
sshd -t
systemctl reload-or-restart ssh

# Ports published by Docker pass by this firewall: compose.yml publishes only 80 and 443, and the
# mailbox of the trial on 127.0.0.1.
ufw default deny incoming > /dev/null
ufw default allow outgoing > /dev/null
for port in 22 80 443; do ufw allow "$port/tcp" > /dev/null; done
ufw --force enable

mkdir -p /etc/kantora /opt/kantora/releases
if [ ! -s /etc/kantora/server.env ]; then
  cat > /etc/kantora/server.env <<CONF
# Settings without secrets (docs/runbooks/server.md).
PUBLIC_HOST=$PUBLIC
PANEL_HOST=$PANEL
CERT_RESOLVER=letsencrypt
MAIL_FROM="Кантора <no-reply@$PUBLIC>"
# The letters stay in a mailbox on the server. Remove when there is real mail.
COMPOSE_PROFILES=trial
CONF
fi

# A copy every night, before the hour for restarts. The changes go to the copies every minute anyway.
cat > /etc/systemd/system/kantora-backup.service <<'CONF'
[Unit]
Description=Copy of the database
After=docker.service
ConditionPathExists=/etc/kantora/release
[Service]
Type=oneshot
ExecStart=/bin/bash -c 'exec /bin/bash "/opt/kantora/releases/$$(cat /etc/kantora/release)/backup.sh"'
CONF
cat > /etc/systemd/system/kantora-backup.timer <<'CONF'
[Unit]
Description=Copy of the database every night
[Timer]
OnCalendar=*-*-* 01:00:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
CONF
systemctl daemon-reload
systemctl enable -q --now kantora-backup.timer
echo 'The server is ready for a version.'
