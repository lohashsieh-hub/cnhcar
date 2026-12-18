#!/usr/bin/env bash
set -Eeuo pipefail

fail() {
  printf 'Offline installation failed: %s\n' "$*" >&2
  exit 1
}

[[ "$EUID" -eq 0 ]] || fail 'Run with sudo: sudo bash install.sh'
[[ -r /etc/os-release ]] || fail 'Cannot read OS release information.'
. /etc/os-release
[[ "${ID:-}" == ubuntu ]] || fail 'This package supports Ubuntu only.'
[[ "$(dpkg --print-architecture)" == amd64 ]] || fail 'This package supports amd64 only.'

PACKAGE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR=/opt/cnhcar-offline
STATE_DIR=/var/lib/cnhcar-offline
BACKUP_DIR=/var/backups/cnhcar-offline
COMPOSE_FILE="$PACKAGE_DIR/compose.yml"
METADATA_FILE="$PACKAGE_DIR/METADATA"
DEB_DIR="$PACKAGE_DIR/docker-debs"

[[ -f "$COMPOSE_FILE" && -f "$METADATA_FILE" && -f "$PACKAGE_DIR/images.tar" && -f "$PACKAGE_DIR/master-data.sql" && -f "$PACKAGE_DIR/host-ops.py" && -f "$PACKAGE_DIR/host-ops.service" ]] || fail 'Package files are incomplete.'
[[ ! -e "$INSTALL_DIR" ]] || fail "$INSTALL_DIR already exists; refusing to overwrite an installation."
command -v sha256sum >/dev/null 2>&1 || fail 'sha256sum is required.'
(cd "$PACKAGE_DIR" && sha256sum --check SHA256SUMS) || fail 'Package checksum verification failed.'

metadata_value() {
  local key="$1"
  awk -F= -v key="$key" '$1 == key { count++; value = substr($0, index($0, "=") + 1) } END { if (count != 1) exit 1; print value }' "$METADATA_FILE"
}

OFFLINE_VERSION="$(metadata_value OFFLINE_VERSION)" || fail 'Invalid package version metadata.'
RELEASE_TAG="$(metadata_value RELEASE_TAG)" || fail 'Invalid release tag metadata.'
SOURCE_COMMIT="$(metadata_value SOURCE_COMMIT)" || fail 'Invalid source commit metadata.'
MASTER_DATA_ID="$(metadata_value MASTER_DATA_ID)" || fail 'Invalid master-data snapshot metadata.'
MASTER_DATA_SOURCE_SHA256="$(metadata_value MASTER_DATA_SOURCE_SHA256)" || fail 'Invalid master-data source checksum metadata.'
[[ "$SOURCE_COMMIT" =~ ^[0-9a-f]{40}$ ]] || fail 'Invalid source commit hash in package metadata.'
[[ "$OFFLINE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Invalid offline package version in metadata.'
[[ -n "$RELEASE_TAG" ]] || fail 'Invalid release tag metadata.'
[[ "$MASTER_DATA_ID" =~ ^[A-Za-z0-9._-]+$ ]] || fail 'Invalid master-data snapshot ID in package metadata.'
[[ "$MASTER_DATA_SOURCE_SHA256" =~ ^[0-9a-f]{64}$ ]] || fail 'Invalid master-data source checksum in package metadata.'
[[ "$(metadata_value MASTER_DATA_TABLES)" == 'units,persons,vehicles,medical_institutions,daily_itinerary_templates' ]] || fail 'Unsupported master-data table list.'
[[ "$(metadata_value FORMAT_VERSION)" == 1 ]] || fail 'Unsupported package format version.'
[[ "$(metadata_value TARGET_UBUNTU)" == 24.04 && "$(metadata_value TARGET_ARCH)" == amd64 ]] || fail 'Package target metadata does not match Ubuntu 24.04 amd64.'
PACKAGE_TARGET_UBUNTU="$(metadata_value TARGET_UBUNTU)"
if [[ "${VERSION_ID:-}" != "$PACKAGE_TARGET_UBUNTU" ]]; then
  printf '\nWARNING: this package targets Ubuntu %s, but the host is Ubuntu %s.\n' "$PACKAGE_TARGET_UBUNTU" "${VERSION_ID:-unknown}"
  printf 'This combination is not listed as fully verified. Continue only if Docker and the host have been checked by the system owner.\n'
  read -r -p 'Type CONTINUE-UNTESTED to accept this risk and continue: ' UNTESTED_CONFIRM
  [[ "$UNTESTED_CONFIRM" == CONTINUE-UNTESTED ]] || fail 'Unverified Ubuntu combination was not accepted.'
fi

docker_preinstalled=true
if ! command -v docker >/dev/null 2>&1; then
  docker_preinstalled=false
  [[ ! -e /var/lib/docker && ! -e /var/lib/containerd ]] || fail 'Docker storage already exists without the Docker CLI; refusing to start a potentially existing installation.'
  [[ -d "$DEB_DIR" ]] || fail 'Docker is missing and bundled Docker packages are unavailable.'
  compgen -G "$DEB_DIR/*.deb" >/dev/null || fail 'Docker is missing and bundled Docker packages are unavailable.'
  if [[ "${VERSION_ID:-}" != "$PACKAGE_TARGET_UBUNTU" ]]; then
    fail "Docker is not installed and the bundled Docker packages target Ubuntu $PACKAGE_TARGET_UBUNTU; refusing to install them on Ubuntu ${VERSION_ID:-unknown}."
  fi
  printf 'Docker is not installed; installing the bundled Ubuntu 24.04 amd64 packages.\n'
  dpkg -i "$DEB_DIR"/*.deb || fail 'Could not install the bundled Docker packages without downloads.'
fi

docker compose version >/dev/null 2>&1 || fail 'Docker Compose is unavailable; refusing to install or replace an existing Docker setup.'
if [[ "$docker_preinstalled" == true ]]; then
  docker info >/dev/null 2>&1 || fail 'Docker daemon is unavailable; start and review existing Docker workloads before installing.'
else
  systemctl enable --now docker || fail 'Could not start the Docker service.'
  docker info >/dev/null 2>&1 || fail 'Docker daemon is not available.'
fi
if docker volume inspect cnhcar_offline_pgdata >/dev/null 2>&1; then
  fail 'The dedicated cnhcar_offline_pgdata volume already exists; refusing to attach to or modify existing database data.'
fi
existing_containers="$(docker ps -aq --filter label=com.docker.compose.project=cnhcar_offline)"
[[ -z "$existing_containers" ]] || fail 'Containers already exist for the cnhcar_offline project; refusing to modify them.'
if docker network inspect cnhcar_offline_default >/dev/null 2>&1; then
  fail 'The cnhcar_offline_default network already exists; refusing to reuse it.'
fi
for image in \
  'cnhcar-offline-api:'"$OFFLINE_VERSION" \
  'cnhcar-offline-web:'"$OFFLINE_VERSION" \
  'cnhcar-offline-postgres:'"$OFFLINE_VERSION"; do
  if docker image inspect "$image" >/dev/null 2>&1; then
    fail "Image tag $image already exists; refusing to overwrite it."
  fi
done

APP_BIND_ADDRESS=''
while :; do
  read -r -p 'Internal IPv4 address assigned to this Ubuntu host: ' APP_BIND_ADDRESS
  if [[ "$APP_BIND_ADDRESS" =~ ^(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$ ]] &&
    ip -o -4 addr show | awk '{split($4, a, "/"); print a[1]}' | grep -Fxq "$APP_BIND_ADDRESS"; then
    break
  fi
  printf 'Enter a valid IPv4 address assigned to this host.\n' >&2
done

APP_PORT=''
while :; do
  read -r -p 'Application port (80 or 1024-65535): ' APP_PORT
  if [[ "$APP_PORT" =~ ^[0-9]{1,5}$ ]] &&
    (( 10#$APP_PORT == 80 || (10#$APP_PORT >= 1024 && 10#$APP_PORT <= 65535) )); then
    APP_PORT=$((10#$APP_PORT))
    break
  fi
  printf 'Port must be 80 or in the range 1024-65535.\n' >&2
done

command -v ss >/dev/null 2>&1 || fail 'ss is required to check the application port.'
if ss -H -ltn "sport = :$APP_PORT" | grep -q .; then
  fail "Port $APP_PORT is already in use; no application volume was created."
fi

DB_PASSWORD="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
SESSION_SECRET="$(head -c 48 /dev/urandom | od -An -tx1 | tr -d ' \n')"
if [[ "$APP_PORT" == 80 ]]; then
  APP_ORIGINS="http://${APP_BIND_ADDRESS}"
else
  APP_ORIGINS="http://${APP_BIND_ADDRESS}:${APP_PORT}"
fi
APP_URL="$APP_ORIGINS"
install -d -m 0750 "$INSTALL_DIR"
install -d -m 0750 /etc/cnhcar /usr/local/lib/cnhcar "$STATE_DIR"
install -d -m 0770 -o root -g 2000 "$BACKUP_DIR"
cp -a "$PACKAGE_DIR"/. "$INSTALL_DIR"/
chmod 0600 "$INSTALL_DIR/METADATA" "$INSTALL_DIR/SHA256SUMS" "$INSTALL_DIR/master-data.sql"
umask 077
cat > "$INSTALL_DIR/.env" <<EOF
OFFLINE_VERSION=$OFFLINE_VERSION
MASTER_DATA_ID=$MASTER_DATA_ID
APP_BIND_ADDRESS=$APP_BIND_ADDRESS
APP_PORT=$APP_PORT
APP_ORIGINS=$APP_ORIGINS
BACKUP_DIR=$BACKUP_DIR
DB_PASSWORD=$DB_PASSWORD
SESSION_SECRET=$SESSION_SECRET
EOF
chmod 0600 "$INSTALL_DIR/.env"
printf '%s\n' "$(cat /proc/sys/kernel/random/uuid)" > "$STATE_DIR/installation-id"
chmod 0600 "$STATE_DIR/installation-id"
install -m 0755 "$INSTALL_DIR/host-ops.py" /usr/local/lib/cnhcar/host-ops.py
install -m 0644 "$INSTALL_DIR/host-ops.service" /etc/systemd/system/cnhcar-host-ops.service
cat > /etc/cnhcar/host-ops.env <<EOF
CNHCAR_HOST_MODE=offline
APP_REPO_DIR=$INSTALL_DIR
APP_ENV_FILE=$INSTALL_DIR/.env
STATE_DIR=$STATE_DIR
BACKUP_DIR=$BACKUP_DIR
CNHCAR_HOST_OPS_SOCKET=/run/cnhcar-ops/ops.sock
CNHCAR_BACKUP_GROUP_ID=2000
EOF
chmod 0640 /etc/cnhcar/host-ops.env
systemctl daemon-reload
systemctl enable --now cnhcar-host-ops.service || fail 'Could not start the restricted host operations service.'

docker load --input "$INSTALL_DIR/images.tar" || fail 'Could not load the bundled Docker images.'
for image in \
  "cnhcar-offline-api:$OFFLINE_VERSION" \
  "cnhcar-offline-web:$OFFLINE_VERSION" \
  "cnhcar-offline-postgres:$OFFLINE_VERSION"; do
  docker image inspect "$image" >/dev/null 2>&1 || fail "Bundled image is missing after load: $image."
done

compose() {
  docker compose --project-name cnhcar_offline --env-file "$INSTALL_DIR/.env" -f "$INSTALL_DIR/compose.yml" "$@"
}

if ! compose up -d; then
  compose ps >&2 || true
  compose logs --no-color --tail=100 db migrate initial-data >&2 || true
  fail 'Could not initialize the offline application. The dedicated database volume was preserved; inspect the logs before retrying.'
fi

printf 'Waiting for database, API, and web health checks'
for attempt in $(seq 1 180); do
  healthy=true
  for service in db api web; do
    container_id="$(compose ps -q "$service")"
    if [[ -z "$container_id" ]] || [[ "$(docker inspect --format '{{.State.Health.Status}}' "$container_id" 2>/dev/null || true)" != healthy ]]; then
      healthy=false
      break
    fi
  done
  if [[ "$healthy" == true ]]; then
    printf '\n'
    break
  fi
  if (( attempt == 180 )); then
    printf '\n' >&2
    compose ps >&2 || true
    compose logs --no-color --tail=100 db migrate initial-data api web >&2 || true
    fail 'Health checks did not pass within 3 minutes. Database data and the named volume were preserved.'
  fi
  printf '.'
  sleep 1
done

response="$(compose exec --no-TTY web wget -qO- http://127.0.0.1/api/health)" || fail 'The application health endpoint did not respond.'
[[ "$response" == *'"status":"ok"'* ]] || fail "Unexpected API health response: $response"

printf '\nOffline package %s installed from %s (%s).\n' "$OFFLINE_VERSION" "$RELEASE_TAG" "$SOURCE_COMMIT"
printf 'Initial master-data snapshot: %s\n' "$MASTER_DATA_ID"
printf 'Application: %s\n' "$APP_URL"
printf 'Database volume: cnhcar_offline_pgdata (persistent; selected initial data was imported)\n'
printf '\nCreate the first CNHCAR system administrator now.\n'
printf 'This account is for CNHCAR and is separate from the Ubuntu administrator account.\n'
if ! compose exec api npm run create-admin; then
  printf '\nThe application is installed and healthy, but CNHCAR administrator setup did not complete.\n' >&2
  printf 'To retry, run this command in an interactive terminal:\n' >&2
  printf '  sudo docker compose --project-name cnhcar_offline --env-file %s/.env -f %s/compose.yml exec api npm run create-admin\n' "$INSTALL_DIR" "$INSTALL_DIR" >&2
  exit 1
fi

printf '\nInitial CNHCAR administrator setup completed.\n'
printf 'Sign in at %s, then use 基礎資料設定 1 > 帳號與角色 to create the account for the CNHCAR system owner.\n' "$APP_URL"
