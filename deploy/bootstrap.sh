#!/usr/bin/env bash
set -Eeuo pipefail

CONTROL_DIR="/opt/cnhcar/control"
APP_DIR="/opt/cnhcar/releases"
STATE_DIR="/var/lib/cnhcar-manager"
BACKUP_DIR="/var/backups/cnhcar"

fail() { printf '錯誤：%s\n' "$*" >&2; exit 1; }
prompt() {
  local label="$1" default="$2" answer
  read -r -p "$label [$default]: " answer
  printf '%s' "${answer:-$default}"
}

[[ "${EUID}" -eq 0 ]] || fail "請在 Ubuntu 主機執行：sudo bash bootstrap.sh"
[[ -r /etc/os-release ]] || fail "無法辨識作業系統。"
. /etc/os-release
[[ "${ID:-}" == ubuntu ]] || fail "目前只支援 Ubuntu。"
[[ "${VERSION_ID:-}" =~ ^(22\.04|24\.04|26\.04)$ ]] || fail "支援 Ubuntu 22.04、24.04 或 26.04 LTS。"
[[ "$(dpkg --print-architecture)" =~ ^(amd64|arm64)$ ]] || fail "目前支援 amd64 與 arm64。"
[[ ! -e /opt/cnhcar ]] || fail "/opt/cnhcar 已存在；請先檢查主機，避免覆蓋既有資料。"

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl git openssh-client openssl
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
docker compose version >/dev/null || fail "Docker Compose 安裝失敗。"

SSH_KEY="$(prompt 'GitHub 唯讀 SSH 私鑰路徑' '/root/.ssh/id_ed25519')"
[[ "$SSH_KEY" == /root/.ssh/* ]] || fail "請先將專用唯讀金鑰放在 /root/.ssh/。"
[[ -r "$SSH_KEY" ]] || fail "無法讀取 SSH 私鑰：$SSH_KEY。"
SSH_KEY_NAME="$(basename -- "$SSH_KEY")"
[[ "$SSH_KEY_NAME" =~ ^[A-Za-z0-9_.-]+$ ]] || fail "SSH 金鑰檔名包含不支援的字元。"
REPOSITORY="$(prompt 'GitHub SSH repository 位址' 'git@github.com:OWNER/REPOSITORY.git')"
[[ "$REPOSITORY" =~ ^git@github\.com:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\.git$ ]] || fail "請使用 git@github.com:OWNER/REPOSITORY.git 格式。"
MANAGER_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}')"
MANAGER_IP="${MANAGER_IP:-$(hostname -I 2>/dev/null | awk '{print $1}')}"
MANAGER_IP="$(prompt '管理中心區網 IPv4 位址' "${MANAGER_IP:-127.0.0.1}")"
[[ "$MANAGER_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || fail "請輸入 IPv4 位址。"
ip -4 addr show | grep -Fq "$MANAGER_IP/" || fail "此 IPv4 位址不是目前主機的網路位址。"
MANAGER_PORT="$(prompt '管理中心連接埠' '9090')"
[[ "$MANAGER_PORT" =~ ^[0-9]+$ ]] && (( 10#$MANAGER_PORT >= 1024 && 10#$MANAGER_PORT <= 65535 )) || fail "連接埠需介於 1024 至 65535。"
MANAGER_URL="http://${MANAGER_IP}:${MANAGER_PORT}"

install -d -m 0750 "$CONTROL_DIR" "$APP_DIR"
install -d -m 0700 "$STATE_DIR" "$BACKUP_DIR" /root/.ssh
install -d -m 0755 /usr/local/lib/docker/cli-plugins
GIT_SSH_COMMAND="ssh -i /root/.ssh/${SSH_KEY_NAME} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${STATE_DIR}/known_hosts"
export GIT_SSH_COMMAND
git ls-remote --exit-code "$REPOSITORY" HEAD >/dev/null || fail "無法讀取 GitHub repository，請檢查 SSH 金鑰權限。"
git clone "$REPOSITORY" "$CONTROL_DIR"
git -C "$CONTROL_DIR" config core.sshCommand "$GIT_SSH_COMMAND"
git clone --no-checkout "$REPOSITORY" "$APP_DIR"
git -C "$APP_DIR" config core.sshCommand "$GIT_SSH_COMMAND"

docker network inspect cnhcar_default >/dev/null 2>&1 || docker network create cnhcar_default >/dev/null
BOOTSTRAP_CODE="$(openssl rand -hex 24)"
BOOTSTRAP_HASH="$(printf '%s' "$BOOTSTRAP_CODE" | sha256sum | awk '{print $1}')"
MANAGER_SECRET="$(openssl rand -hex 48)"
cat > "$STATE_DIR/control-state.json" <<EOF
{"setupComplete":false,"repositoryUrl":"$REPOSITORY","activationHash":"$BOOTSTRAP_HASH"}
EOF
chmod 0600 "$STATE_DIR/control-state.json"
cat > "$STATE_DIR/manager.env" <<EOF
MANAGER_BIND_ADDRESS=$MANAGER_IP
MANAGER_PUBLIC_URL=$MANAGER_URL
MANAGER_PORT=$MANAGER_PORT
REPOSITORY_URL=$REPOSITORY
SSH_KEY_NAME=$SSH_KEY_NAME
MANAGER_SESSION_SECRET=$MANAGER_SECRET
EOF
chmod 0600 "$STATE_DIR/manager.env"

cat > /usr/local/bin/cnhcar-recovery <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
export APP_REPO_DIR=/opt/cnhcar/releases
export APP_ENV_FILE=/var/lib/cnhcar-manager/app.env
export BACKUP_DIR=/var/backups/cnhcar
exec bash /opt/cnhcar/control/deploy/manage.sh "$@"
EOF
chmod 0755 /usr/local/bin/cnhcar-recovery

docker compose --env-file "$STATE_DIR/manager.env" -f "$CONTROL_DIR/deploy/manager-compose.yml" up -d --build
printf '\n管理中心已啟動：%s\n' "$MANAGER_URL"
printf '請在瀏覽器開啟管理中心，並輸入一次性啟用碼：\n%s\n' "$BOOTSTRAP_CODE"
printf '\n啟用碼只會顯示這一次。主系統安裝、更新、狀態與備份復原都可在管理中心操作。\n'
