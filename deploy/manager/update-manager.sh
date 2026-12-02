#!/usr/bin/env bash
set -Eeuo pipefail

JOB_ID="${1:?missing update job id}"
CONTROL_REPO_DIR="${CONTROL_REPO_DIR:-/opt/cnhcar/control}"
MANAGER_STATE_DIR="${MANAGER_STATE_DIR:-/var/lib/cnhcar-manager}"
MANAGER_ENV_FILE="${MANAGER_ENV_FILE:-$MANAGER_STATE_DIR/manager.env}"
MANAGER_COMPOSE_FILE="${MANAGER_COMPOSE_FILE:-$CONTROL_REPO_DIR/deploy/manager-compose.yml}"
MANAGER_CONTAINER="cnhcar-manager"
STATUS_FILE="$MANAGER_STATE_DIR/manager-update.json"
LOG_FILE="$MANAGER_STATE_DIR/manager-update.log"

mkdir -p "$MANAGER_STATE_DIR"
: > "$LOG_FILE"
exec > >(tee -a "$LOG_FILE") 2>&1

write_status() {
  local status="$1" message="$2"
  UPDATE_STATUS_FILE="$STATUS_FILE" UPDATE_JOB_ID="$JOB_ID" UPDATE_STATUS="$status" UPDATE_MESSAGE="$message" node - <<'NODE'
const fs = require('node:fs');
const file = process.env.UPDATE_STATUS_FILE;
const tmp = `${file}.tmp`;
const value = {
  id: process.env.UPDATE_JOB_ID,
  status: process.env.UPDATE_STATUS,
  message: process.env.UPDATE_MESSAGE,
  updatedAt: new Date().toISOString(),
};
fs.writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
fs.renameSync(tmp, file);
NODE
}

on_error() {
  local code=$?
  trap - ERR
  printf '管理中心更新失敗，錯誤代碼 %s。\n' "$code" >&2
  write_status failed "更新失敗，請查看作業記錄。"
  exit "$code"
}
fail_update() {
  local message="$1"
  printf '%s\n' "$message" >&2
  write_status failed "$message"
  exit 1
}
trap on_error ERR

[[ -r "$MANAGER_ENV_FILE" ]] || fail_update "找不到管理中心環境設定檔。"
[[ -d "$CONTROL_REPO_DIR/.git" ]] || fail_update "找不到管理中心控制 repository。"
write_status running "正在取得 GitHub main 最新版本。"
git -C "$CONTROL_REPO_DIR" fetch --prune origin main
git -C "$CONTROL_REPO_DIR" checkout --detach FETCH_HEAD

write_status running "正在建置管理中心新版本。"
docker compose --project-name cnhcar-manager --env-file "$MANAGER_ENV_FILE" -f "$MANAGER_COMPOSE_FILE" up -d --build --force-recreate manager

write_status running "管理中心正在重新啟動並執行健康檢查。"
for _ in $(seq 1 120); do
  health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$MANAGER_CONTAINER" 2>/dev/null || true)"
  if [[ "$health" == healthy ]]; then
    write_status succeeded "管理中心已更新並恢復服務。"
    echo "管理中心更新完成。"
    exit 0
  fi
  if [[ "$health" == exited || "$health" == dead ]]; then
    docker logs --tail=80 "$MANAGER_CONTAINER" || true
    echo "管理中心容器未能正常啟動。" >&2
    exit 1
  fi
  sleep 2
done
docker logs --tail=80 "$MANAGER_CONTAINER" || true
echo "等待管理中心健康檢查逾時。" >&2
exit 1
