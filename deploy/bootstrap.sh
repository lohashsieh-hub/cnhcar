#!/usr/bin/env bash
set -Eeuo pipefail

CONTROL_DIR=/opt/cnhcar/control
APP_DIR=/opt/cnhcar/releases
STATE_DIR=/var/lib/cnhcar-manager
BACKUP_DIR=/var/backups/cnhcar

fail() { printf 'Setup failed: %s\n' "$*" >&2; exit 1; }
prompt() {
  local label="$1" default="$2" answer
  read -r -p "$label [$default]: " answer
  printf '%s' "${answer:-$default}"
}
validate_origin() {
  local value="$1" origin_port
  [[ "$value" =~ ^http://([A-Za-z0-9.-]+)(:([0-9]{1,5}))?$ ]] || return 1
  origin_port="${BASH_REMATCH[3]:-80}"
  [[ "$origin_port" == "$APP_PORT" ]]
}
normalize_origin() {
  local value="$1"
  validate_origin "$value" || return 1
  if [[ "$APP_PORT" == 80 && "$value" == *:80 ]]; then value="${value%:80}"; fi
  printf '%s' "$value"
}

[[ "$EUID" -eq 0 ]] || fail 'Run with sudo: sudo bash deploy/bootstrap.sh'
[[ -r /etc/os-release ]] || fail 'Cannot read OS release information.'
. /etc/os-release
[[ "${ID:-}" == ubuntu ]] || fail 'This installer supports Ubuntu only.'
[[ "${VERSION_ID:-}" =~ ^(22\.04|24\.04|26\.04)$ ]] || fail 'Supported releases are Ubuntu 22.04, 24.04, and 26.04 LTS.'
[[ "$(dpkg --print-architecture)" =~ ^(amd64|arm64)$ ]] || fail 'Supported architectures are amd64 and arm64.'
[[ ! -e /opt/cnhcar ]] || fail '/opt/cnhcar already exists; refusing to overwrite an installation.'

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl git openssh-client openssh-server openssl python3
systemctl enable --now ssh
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
CODENAME="${UBUNTU_CODENAME:-$VERSION_CODENAME}"
ARCH="$(dpkg --print-architecture)"
cat > /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${CODENAME}
Components: stable
Architectures: ${ARCH}
Signed-By: /etc/apt/keyrings/docker.asc
EOF
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
docker compose version >/dev/null || fail 'Docker Compose installation failed.'

GITHUB_KEY="$(prompt 'GitHub read-only SSH private key path' '/root/.ssh/id_ed25519')"
[[ "$GITHUB_KEY" == /root/.ssh/* && -r "$GITHUB_KEY" ]] || fail 'Place the GitHub read-only key under /root/.ssh first.'
GITHUB_KEY_NAME="$(basename -- "$GITHUB_KEY")"
[[ "$GITHUB_KEY_NAME" =~ ^[A-Za-z0-9_.-]+$ ]] || fail 'Unsupported SSH key filename.'
REPOSITORY="$(prompt 'GitHub SSH repository' 'git@github.com:OWNER/REPOSITORY.git')"
[[ "$REPOSITORY" =~ ^git@github\.com:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\.git$ ]] || fail 'Repository must use git@github.com:OWNER/REPOSITORY.git format.'
LOCAL_PUBLIC_KEY="$(prompt 'Windows local manager SSH public key path on Ubuntu' '/root/.ssh/cnhcar_deploy.pub')"
[[ -r "$LOCAL_PUBLIC_KEY" ]] || fail 'Copy the Windows local manager public key to Ubuntu before setup.'

HOST_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}')"
HOST_IP="${HOST_IP:-$(hostname -I 2>/dev/null | awk '{print $1}')}"
APP_BIND_ADDRESS="$(prompt 'Application bind IPv4 address' "${HOST_IP:-0.0.0.0}")"
[[ "$APP_BIND_ADDRESS" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || fail 'Enter a valid IPv4 address.'
[[ "$APP_BIND_ADDRESS" == 0.0.0.0 ]] || ip -4 addr show | grep -Fq "$APP_BIND_ADDRESS/" || fail 'Bind address is not assigned to this Ubuntu host.'
APP_PORT="$(prompt 'Application HTTP port' '80')"
[[ "$APP_PORT" =~ ^[0-9]{1,5}$ ]] && (( 10#$APP_PORT == 80 || (10#$APP_PORT >= 1024 && 10#$APP_PORT <= 65535) )) || fail 'Port must be 80 or in the range 1024-65535.'
APP_PORT=$((10#$APP_PORT))
APP_URL="$(prompt 'Primary application origin' "http://${HOST_IP:-127.0.0.1}")"
APP_URL="$(normalize_origin "$APP_URL")" || fail 'Primary origin must be an http origin using the configured port.'
ADDITIONAL_ORIGINS="$(prompt 'Additional allowed origins (comma-separated, optional)' '')"
if [[ -n "$ADDITIONAL_ORIGINS" ]]; then
  IFS=',' read -r -a origin_list <<< "$ADDITIONAL_ORIGINS"
  normalized_origins=()
  for origin in "${origin_list[@]}"; do
    normalized="$(normalize_origin "$origin")" || fail "Invalid additional origin: $origin"
    normalized_origins+=("$normalized")
  done
  ADDITIONAL_ORIGINS="$(IFS=,; printf '%s' "${normalized_origins[*]}")"
fi
INITIAL_TAG="$(prompt 'Initial GitHub release tag' 'v1.0.7')"
[[ "$INITIAL_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Release tag must use vX.Y.Z format.'

install -d -m 0750 "$CONTROL_DIR" "$APP_DIR"
install -d -m 0700 "$STATE_DIR" "$BACKUP_DIR" /root/.ssh
chmod 0600 "$GITHUB_KEY"
GIT_SSH_COMMAND="ssh -i /root/.ssh/${GITHUB_KEY_NAME} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${STATE_DIR}/known_hosts"
export GIT_SSH_COMMAND
git ls-remote --exit-code "$REPOSITORY" HEAD >/dev/null || fail 'Cannot read the GitHub repository with the configured SSH key.'
git clone "$REPOSITORY" "$CONTROL_DIR"
git -C "$CONTROL_DIR" config core.sshCommand "$GIT_SSH_COMMAND"
git clone --no-checkout "$REPOSITORY" "$APP_DIR"
git -C "$APP_DIR" config core.sshCommand "$GIT_SSH_COMMAND"
git -C "$APP_DIR" fetch --tags --prune origin
git -C "$APP_DIR" rev-parse -q --verify "refs/tags/$INITIAL_TAG^{commit}" >/dev/null || fail "Release tag $INITIAL_TAG was not found on GitHub."

docker network inspect cnhcar_default >/dev/null 2>&1 || docker network create cnhcar_default >/dev/null
DB_PASSWORD="$(openssl rand -hex 32)"
SESSION_SECRET="$(openssl rand -hex 48)"
cat > "$STATE_DIR/app.env" <<EOF
APP_BIND_ADDRESS=$APP_BIND_ADDRESS
APP_PORT=$APP_PORT
APP_ORIGINS=$APP_URL${ADDITIONAL_ORIGINS:+,$ADDITIONAL_ORIGINS}
DB_PASSWORD=$DB_PASSWORD
DATABASE_URL=postgresql://postgres:$DB_PASSWORD@db:5432/cnhcar
SESSION_SECRET=$SESSION_SECRET
EOF
chmod 0600 "$STATE_DIR/app.env"

cat > /usr/local/bin/cnhcar-recovery <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
export APP_REPO_DIR=/opt/cnhcar/releases
export APP_ENV_FILE=/var/lib/cnhcar-manager/app.env
export BACKUP_DIR=/var/backups/cnhcar
exec bash /opt/cnhcar/control/deploy/manage.sh "$@"
EOF
chmod 0755 /usr/local/bin/cnhcar-recovery

bash "$CONTROL_DIR/deploy/remote-control/install.sh" "$LOCAL_PUBLIC_KEY"
APP_REPO_DIR="$APP_DIR" APP_ENV_FILE="$STATE_DIR/app.env" BACKUP_DIR="$BACKUP_DIR" bash "$CONTROL_DIR/deploy/manage.sh" install "$INITIAL_TAG"
docker compose --project-name cnhcar --env-file "$STATE_DIR/app.env" -f "$APP_DIR/deploy/compose.yml" exec -it api node scripts/create-admin.js

printf '\nUbuntu application deployed at %s\n' "$APP_URL"
printf 'Start the Windows local manager with deploy/start-local-manager.ps1 and configure SSH user cnhcar-deploy.\n'
printf 'The Ubuntu web control panel is not installed; keep the restricted SSH gateway and cnhcar-recovery for management.\n'
