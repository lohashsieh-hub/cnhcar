#!/usr/bin/env bash
set -Eeuo pipefail

fail() { printf 'Offline update failed: %s\n' "$*" >&2; exit 1; }
confirm() {
  local answer
  read -r -p "$1 [y/N]: " answer
  [[ "${answer,,}" == y || "${answer,,}" == yes ]] || return 1
}

[[ "$EUID" -eq 0 ]] || fail 'Run with sudo: sudo bash update.sh'
[[ -r /etc/os-release ]] || fail 'Cannot read OS release information.'
. /etc/os-release
[[ "${ID:-}" == ubuntu ]] || fail 'This updater supports Ubuntu hosts only.'
command -v docker >/dev/null 2>&1 || fail 'Docker is unavailable.'
docker compose version >/dev/null 2>&1 || fail 'Docker Compose is unavailable.'
docker info >/dev/null 2>&1 || fail 'Docker daemon is unavailable.'

PACKAGE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR=/opt/cnhcar-offline
ENV_FILE="$INSTALL_DIR/.env"
COMPOSE_FILE="$INSTALL_DIR/compose.yml"
BACKUP_DIR=/var/backups/cnhcar-offline
ROLLOVER_DIR="$BACKUP_DIR/update-rollback"
[[ -d "$INSTALL_DIR" && -f "$ENV_FILE" && -f "$COMPOSE_FILE" ]] || fail 'CNHCAR offline installation was not found.'
[[ -f "$PACKAGE_DIR/images.tar" && -f "$PACKAGE_DIR/METADATA" && -f "$PACKAGE_DIR/SHA256SUMS" ]] || fail 'Update package is incomplete.'
(cd "$PACKAGE_DIR" && sha256sum --check SHA256SUMS) || fail 'Update package checksum verification failed.'

metadata_value() {
  local key="$1"
  awk -F= -v key="$key" '$1 == key { count++; value = substr($0, index($0, "=") + 1) } END { if (count != 1) exit 1; print value }' "$PACKAGE_DIR/METADATA"
}

[[ "$(metadata_value FORMAT_VERSION)" == 2 ]] || fail 'Unsupported update package format.'
TARGET_VERSION="$(metadata_value OFFLINE_VERSION)" || fail 'Missing target offline version.'
SOURCE_VERSION="$(metadata_value SOURCE_OFFLINE_VERSION)" || fail 'Missing source offline version.'
TARGET_UBUNTU="$(metadata_value TARGET_UBUNTU)" || fail 'Missing target Ubuntu metadata.'
TARGET_ARCH="$(metadata_value TARGET_ARCH)" || fail 'Missing target architecture metadata.'
[[ "$(dpkg --print-architecture)" == "$TARGET_ARCH" ]] || fail "Package targets $TARGET_ARCH; host architecture is $(dpkg --print-architecture)."

CURRENT_VERSION="$(awk -F= '$1=="OFFLINE_VERSION"{print substr($0,index($0,"=")+1)}' "$ENV_FILE")"
[[ -n "$CURRENT_VERSION" ]] || fail 'Could not read current offline version.'
if [[ "$TARGET_UBUNTU" != "${VERSION_ID:-}" ]]; then
  printf '\nWARNING: update package target Ubuntu is %s, host is %s.\n' "$TARGET_UBUNTU" "${VERSION_ID:-unknown}"
  printf 'This combination has not been listed as fully verified for this package.\n'
  confirm "Continue with this unverified Ubuntu combination?" || fail 'Update cancelled.'
fi
[[ "$SOURCE_VERSION" == "$CURRENT_VERSION" ]] || fail "Update source is $SOURCE_VERSION, but installed version is $CURRENT_VERSION."

printf '\nCNHCAR update summary\n'
printf '  installed: %s\n' "$CURRENT_VERSION"
printf '  target:    %s\n' "$TARGET_VERSION"
printf '  host:      Ubuntu %s %s\n' "${VERSION_ID:-unknown}" "$(dpkg --print-architecture)"
printf '  data:      existing database volume will be kept\n'
confirm 'Create backup and apply this update?' || fail 'Update cancelled.'

install -d -m 0770 -o root -g 2000 "$BACKUP_DIR" "$ROLLOVER_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DB_BACKUP="$BACKUP_DIR/cnhcar-$STAMP.dump"
compose() { docker compose --project-name cnhcar_offline --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"; }

printf 'Creating database backup: %s\n' "$DB_BACKUP"
compose exec -T db pg_dump -U postgres -d cnhcar -Fc > "$DB_BACKUP" || { rm -f -- "$DB_BACKUP"; fail 'Database backup failed.'; }

ROLLBACK_IMAGES="$ROLLOVER_DIR/images-$STAMP.tar"
docker save --output "$ROLLBACK_IMAGES" \
  "cnhcar-offline-api:$CURRENT_VERSION" \
  "cnhcar-offline-web:$CURRENT_VERSION" \
  "cnhcar-offline-postgres:$CURRENT_VERSION" || fail 'Could not save rollback images.'
cp -p "$ENV_FILE" "$ROLLOVER_DIR/env-$STAMP"

rollback() {
  set +e
  cp -p "$ROLLOVER_DIR/env-$STAMP" "$ENV_FILE"
  docker load --input "$ROLLBACK_IMAGES" >/dev/null
  compose up -d db migrate api web
  set -e
}

docker load --input "$PACKAGE_DIR/images.tar" || fail 'Could not load update images.'
sed -E "s/^OFFLINE_VERSION=.*/OFFLINE_VERSION=$TARGET_VERSION/" "$ENV_FILE" > "$ENV_FILE.new"
chmod 0600 "$ENV_FILE.new"
mv -f "$ENV_FILE.new" "$ENV_FILE"

if ! compose up -d db migrate api web; then
  rollback
  fail "Update containers failed to start; attempted rollback. Database backup: $DB_BACKUP"
fi

compose ps >/dev/null
printf 'Waiting for updated services'
for attempt in $(seq 1 180); do
  healthy=true
  for service in db api web; do
    container_id="$(compose ps -q "$service")"
    [[ -n "$container_id" ]] || { healthy=false; break; }
    status="$(docker inspect --format '{{.State.Health.Status}}' "$container_id" 2>/dev/null || true)"
    [[ "$status" == healthy ]] || { healthy=false; break; }
  done
  if [[ "$healthy" == true ]]; then
    printf '\nUpdate completed: %s -> %s\n' "$CURRENT_VERSION" "$TARGET_VERSION"
    printf 'Database backup: %s\n' "$DB_BACKUP"
    exit 0
  fi
  printf '.'
  sleep 1
done
rollback
fail "Health checks timed out; attempted rollback. Database backup: $DB_BACKUP"
