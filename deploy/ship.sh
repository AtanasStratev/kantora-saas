#!/bin/bash
# Builds the version of the last commit here, sends it to the server and puts it on.
#   deploy/ship.sh root@<address>
#   SSH_OPTS='-i <key> -p 2222'   another key or port       SKIP_BUILD=1   the images are built
#   ONLY_SEND=1   does not put it on: before rebuild.sh on a new server
# The images of older versions stay on the server and take space (docs/runbooks/server.md).
set -euo pipefail
cd "$(dirname "$0")/.."
SERVER=${1:?root@address}
read -ra OPTS <<< "${SSH_OPTS:--i $HOME/.ssh/kantora_trial}"
remote() { ssh "${OPTS[@]}" -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 "$SERVER" "$@"; }

[ -z "$(git status --porcelain)" ] || { echo 'There are changes that are not committed.'; exit 1; }
VERSION=$(git rev-parse --short=10 HEAD)
IMAGES=()
for image in web worker tools postgres; do IMAGES+=("kantora/$image:$VERSION"); done
remote 'test -s /etc/kantora/server.env' || { echo 'Run setup.sh on the server first.'; exit 1; }

if [ -z "${SKIP_BUILD:-}" ]; then
  echo "Images of $VERSION"
  docker build -q --platform linux/amd64 -t "kantora/postgres:$VERSION" deploy/postgres
  for t in web worker tools; do
    docker build -q --platform linux/amd64 -f deploy/Dockerfile --target "$t" -t "kantora/$t:$VERSION" .
  done
  docker build -q --platform linux/amd64 -f deploy/Dockerfile --target maps -o "release-maps/$VERSION" .
fi
echo 'Sending'
docker save "${IMAGES[@]}" | gzip -1 | remote 'gunzip | docker load'
DIR=/opt/kantora/releases/$VERSION
git -c core.autocrlf=false archive HEAD deploy | remote "mkdir -p $DIR && tar -x --strip-components=1 -C $DIR"
[ -z "${ONLY_SEND:-}" ] || { echo "Sent: $VERSION"; exit 0; }
remote "bash $DIR/release.sh $VERSION"
