#!/usr/bin/env bash
set -Eeuo pipefail

[[ "$(dpkg --print-architecture)" == amd64 ]] || {
  echo 'Docker package download container must be amd64.' >&2
  exit 1
}

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
printf '%s\n' \
  'deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable' \
  > /etc/apt/sources.list.d/docker.list

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install \
  --download-only \
  --yes \
  --no-install-recommends \
  docker-ce \
  docker-ce-cli \
  containerd.io \
  docker-buildx-plugin \
  docker-compose-plugin

cp /var/cache/apt/archives/*.deb /out/
compgen -G '/out/*.deb' >/dev/null || {
  echo 'No Docker installation packages were downloaded.' >&2
  exit 1
}
