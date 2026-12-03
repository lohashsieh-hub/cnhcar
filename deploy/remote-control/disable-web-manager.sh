#!/usr/bin/env bash
set -Eeuo pipefail

STATE_DIR=/var/lib/cnhcar-manager
CONTAINER=cnhcar-manager
IMAGE=cnhcar-manager:local
[[ "$EUID" -eq 0 ]] || { echo 'Run with sudo.' >&2; exit 1; }
docker info >/dev/null
if docker ps --format '{{.Names}}' | grep -Eq '^cnhcar-manager-updater-'; then
  echo 'A legacy manager update is still running. Wait for it to finish, then run this cleanup again.' >&2
  exit 1
fi

while IFS= read -r updater; do
  [[ -n "$updater" ]] && docker rm --force "$updater" >/dev/null
done < <(docker ps --all --format '{{.Names}}' | grep -E '^cnhcar-manager-updater-' || true)

if docker container inspect "$CONTAINER" >/dev/null 2>&1; then
  docker rm --force "$CONTAINER" >/dev/null
fi
if docker image inspect "$IMAGE" >/dev/null 2>&1; then
  docker image rm "$IMAGE" >/dev/null
fi

# Keep app.env: the Ubuntu application and recovery tools still use it.
if [[ -d "$STATE_DIR" ]]; then
  rm -f -- "$STATE_DIR/manager.env" "$STATE_DIR/control-state.json" \
    "$STATE_DIR/manager-update.json" "$STATE_DIR/manager-update.log"
fi

echo 'Legacy Ubuntu web manager removed. Application containers, database, app.env, releases, and backups were preserved.'
