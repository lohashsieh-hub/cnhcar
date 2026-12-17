#!/usr/bin/env bash
set -Eeuo pipefail

APP_REPO_DIR="${APP_REPO_DIR:-/opt/cnhcar/releases}"
APP_ENV_FILE="${APP_ENV_FILE:-/var/lib/cnhcar-manager/app.env}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/cnhcar}"
CONTROL_REPO_DIR="${CONTROL_REPO_DIR:-/opt/cnhcar/control}"
COMPOSE_FILE="$APP_REPO_DIR/deploy/compose.yml"

fail() { printf '錯誤：%s\n' "$*" >&2; exit 1; }
acquire_operation_lock() {
  exec 9>/run/lock/cnhcar-maintenance.lock
  flock -n 9 || fail "另一項備份、還原或部署正在執行，請稍後再試。"
}
compose() { docker compose --project-name cnhcar --env-file "$APP_ENV_FILE" -f "$COMPOSE_FILE" "$@"; }
require_env() { [[ -r "$APP_ENV_FILE" && -f "$APP_ENV_FILE" ]] || fail "主系統尚未完成首次設定。"; }
require_config() { require_env; [[ -f "$COMPOSE_FILE" ]] || fail "主系統程式目錄缺少 deploy/compose.yml。"; }
read_env() { awk -F= -v key="$1" '$1 == key {sub(/^[^=]*=/, ""); print; exit}' "$APP_ENV_FILE"; }
sync_control_main() {
  local dirty current remote
  [[ -d "$CONTROL_REPO_DIR/.git" ]] || fail "找不到 Ubuntu 控制 repository：$CONTROL_REPO_DIR"
  dirty="$(git -C "$CONTROL_REPO_DIR" status --porcelain --untracked-files=all)" || fail "無法檢查 Ubuntu 控制 repository。"
  [[ -z "$dirty" ]] || fail "Ubuntu 控制 repository 有未提交修改；為避免覆蓋，已停止部署。請先檢查：$dirty"
  git -C "$CONTROL_REPO_DIR" fetch --quiet --prune origin main || fail "無法取得 GitHub main，已停止部署。"
  current="$(git -C "$CONTROL_REPO_DIR" rev-parse HEAD)" || fail "無法讀取 Ubuntu 控制版本。"
  remote="$(git -C "$CONTROL_REPO_DIR" rev-parse FETCH_HEAD)" || fail "無法讀取 GitHub 控制版本。"
  if [[ "$current" != "$remote" ]]; then
    git -C "$CONTROL_REPO_DIR" checkout --detach FETCH_HEAD || fail "無法更新 Ubuntu 控制程式；主系統尚未開始部署。"
    export CNHCAR_CONTROL_SYNCED=1
    exec bash "$CONTROL_REPO_DIR/deploy/manage.sh" "$@"
  fi
}
wait_healthy() {
  local url tries=60
  url="${CNHCAR_HEALTH_URL:-http://$(read_env APP_BIND_ADDRESS):$(read_env APP_PORT)/api/health}"
  while (( tries-- > 0 )); do
    if curl --fail --silent --max-time 3 "$url" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  compose ps >&2
  compose logs --tail=100 api migrate web >&2 || true
  return 1
}
create_backup() {
  local stamp destination
  stamp="$(date -u +%Y%m%dT%H%M%S%6NZ)"
  destination="$BACKUP_DIR/cnhcar-$stamp.dump"
  install -d -m 2750 -o root -g 2000 "$BACKUP_DIR"
  compose exec -T db pg_dump -U postgres -d cnhcar -Fc > "$destination" || { rm -f -- "$destination"; fail "資料庫備份失敗，作業已停止。"; }
  [[ -s "$destination" ]] || fail "資料庫備份是空檔，作業已停止。"
  chmod 0600 "$destination"
  chgrp 2000 "$destination" 2>/dev/null || true
  chmod 0640 "$destination"
  write_audit database-backup "$(basename -- "$destination")"
  printf '%s\n' "$destination"
}
write_audit() {
  local action="$1" filename="$2" result="${3:-success}" actor="${CNHCAR_ACTOR:-$(id -un)}"
  python3 "$CONTROL_REPO_DIR/deploy/host-ops.py" --audit "$action" "$filename" "$actor" "$result" >/dev/null 2>&1 || true
}
install_host_ops() {
  local script="$CONTROL_REPO_DIR/deploy/host-ops.py"
  local unit="$CONTROL_REPO_DIR/deploy/host-ops.service"
  [[ -f "$script" && -f "$unit" ]] || fail "受限系統操作元件缺少安裝檔。"
  install -d -m 0750 /etc/cnhcar /usr/local/lib/cnhcar
  install -m 0755 "$script" /usr/local/lib/cnhcar/host-ops.py
  install -m 0644 "$unit" /etc/systemd/system/cnhcar-host-ops.service
  if [[ -f "$CONTROL_REPO_DIR/deploy/remote-control/gateway.sh" ]]; then
    install -m 0755 "$CONTROL_REPO_DIR/deploy/remote-control/gateway.sh" /usr/local/sbin/cnhcar-remote-gateway
  fi
  if [[ ! -f /etc/cnhcar/host-ops.env ]]; then
    umask 077
    cat > /etc/cnhcar/host-ops.env <<EOF
CNHCAR_HOST_MODE=managed
APP_REPO_DIR=$APP_REPO_DIR
APP_ENV_FILE=$APP_ENV_FILE
STATE_DIR=/var/lib/cnhcar-manager
BACKUP_DIR=$BACKUP_DIR
CNHCAR_HOST_OPS_SOCKET=/run/cnhcar-ops/ops.sock
CNHCAR_BACKUP_GROUP_ID=2000
EOF
    chmod 0640 /etc/cnhcar/host-ops.env
  fi
  install -d -m 2750 -o root -g 2000 "$BACKUP_DIR"
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'cnhcar-*.dump' -exec chgrp 2000 {} + -exec chmod 0640 {} +
  systemctl daemon-reload
  systemctl enable cnhcar-host-ops.service
  systemctl restart cnhcar-host-ops.service
  local attempt
  for ((attempt = 0; attempt < 50; attempt++)); do
    [[ -S /run/cnhcar-ops/ops.sock ]] && return 0
    sleep 0.1
  done
  fail "受限系統操作服務未能啟動。"
}
restore_file() {
  local filename="$1" backup="$BACKUP_DIR/$1"
  [[ "$filename" =~ ^cnhcar-[0-9TZ]+\.dump$ && -s "$backup" ]] || fail "找不到有效的資料庫備份。"
  local safety_backup
  safety_backup="$(create_backup)"
  compose stop web api >/dev/null 2>&1 || true
  if cat "$backup" | compose exec -T db pg_restore -U postgres -d cnhcar --clean --if-exists --no-owner --exit-on-error &&
    compose up -d && wait_healthy; then
    write_audit database-restore "$filename"
    return 0
  fi
  printf '資料庫還原失敗，嘗試還原操作前的備份：%s\n' "$safety_backup" >&2
  compose stop web api >/dev/null 2>&1 || true
  if cat "$safety_backup" | compose exec -T db pg_restore -U postgres -d cnhcar --clean --if-exists --no-owner --exit-on-error &&
    compose up -d && wait_healthy; then
    write_audit database-restore "$filename" "failed-recovered"
    fail "資料庫還原失敗；已用操作前備份復原目前資料。"
  fi
  write_audit database-restore "$filename" "failed-recovery-required"
  fail "資料庫還原與自動復原皆失敗，請保留備份 $safety_backup 並立即檢查主機。"
}
delete_backup() {
  local filename="$1"
  [[ "$filename" =~ ^cnhcar-[0-9TZ]+\.dump$ ]] || fail "備份檔名錯誤。"
  [[ -f "$BACKUP_DIR/$filename" ]] || fail "找不到資料庫備份。"
  rm -- "$BACKUP_DIR/$filename"
  write_audit backup-delete "$filename"
  printf '已刪除資料庫備份：%s\n' "$filename"
}
validate_tag() {
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$ ]] || fail "版本標籤格式錯誤。"
  git -C "$APP_REPO_DIR" rev-parse -q --verify "refs/tags/$1^{commit}" >/dev/null || fail "GitHub 中找不到版本標籤 $1。"
}
install_release() {
  local tag="$1"
  install_host_ops
  git -C "$APP_REPO_DIR" fetch --tags --prune origin
  validate_tag "$tag"
  git -C "$APP_REPO_DIR" checkout --detach "refs/tags/$tag"
  [[ -f "$COMPOSE_FILE" ]] || fail "版本 $tag 缺少 deploy/compose.yml，無法安裝。"
  compose up -d --build || fail "主系統容器啟動失敗。"
  wait_healthy || fail "主系統健康檢查失敗。"
  printf '首次安裝版本 %s 已完成。\n' "$tag"
}
update_release() {
  local tag="$1" previous backup
  install_host_ops
  git -C "$APP_REPO_DIR" fetch --tags --prune origin
  validate_tag "$tag"
  previous="$(git -C "$APP_REPO_DIR" rev-parse HEAD)"
  [[ "$(git -C "$APP_REPO_DIR" rev-parse "refs/tags/$tag^{commit}")" != "$previous" ]] || { printf '目前已是 %s。\n' "$tag"; return 0; }
  compose stop web api >/dev/null
  backup="$(create_backup)"
  git -C "$APP_REPO_DIR" checkout --detach "refs/tags/$tag"
  if compose up -d --build && wait_healthy; then
    printf '更新至 %s 完成；更新前備份：%s\n' "$tag" "$backup"
    return 0
  fi
  printf '更新失敗，回復程式與資料庫。\n' >&2
  compose stop web api >/dev/null 2>&1 || true
  git -C "$APP_REPO_DIR" checkout --detach "$previous" || fail "無法回復舊程式。備份保留於 $backup"
  restore_file "$(basename -- "$backup")" || fail "自動資料庫回復失敗。備份保留於 $backup"
  fail "更新失敗，已回復舊程式與資料庫。備份保留於 $backup"
}
show_logs() {
  local service="${1:-api}"
  [[ "$service" =~ ^(db|migrate|api|web)$ ]] || fail "服務名稱錯誤。"
  compose logs --no-color --tail=120 "$service"
}

command="${1:-help}"
case "$command" in
  install)
    require_env
    [[ $# -eq 2 ]] || fail "用法：manage.sh install <tag>"
    install_release "$2"
    ;;
  update)
    require_config
    [[ $# -eq 2 ]] || fail "用法：manage.sh update <tag>"
    if [[ "${CNHCAR_CONTROL_SYNCED:-0}" != 1 ]]; then sync_control_main "$@"; fi
    acquire_operation_lock
    update_release "$2"
    ;;
  start)
    require_config
    acquire_operation_lock
    compose up -d --build
    wait_healthy
    ;;
  stop)
    require_config
    acquire_operation_lock
    compose stop
    ;;
  restart)
    require_config
    acquire_operation_lock
    compose restart
    wait_healthy
    ;;
  configure-network)
    require_config
    acquire_operation_lock
    compose up -d --force-recreate api web
    wait_healthy
    ;;
  status)
    require_config
    compose ps --all --format json
    ;;
  logs)
    require_config
    show_logs "${2:-api}"
    ;;
  backup)
    require_config
    acquire_operation_lock
    create_backup
    ;;
  backups)
    require_config
    find "$BACKUP_DIR" -maxdepth 1 -type f -name 'cnhcar-*.dump' -printf '%f\t%s\t%TY-%Tm-%Td %TH:%TM\n' | sort -r
    ;;
  backup-download)
    require_config
    [[ $# -eq 2 && "$2" =~ ^cnhcar-[0-9TZ]+\.dump$ && -s "$BACKUP_DIR/$2" ]] || fail "找不到資料庫備份。"
    cat -- "$BACKUP_DIR/$2"
    ;;
  backup-delete)
    require_config
    [[ $# -eq 2 ]] || fail "用法：manage.sh backup-delete <backup-file>"
    acquire_operation_lock
    delete_backup "$2"
    ;;
  restore)
    require_config
    [[ $# -eq 2 ]] || fail "用法：manage.sh restore <backup-file>"
    acquire_operation_lock
    [[ "$2" =~ ^cnhcar-[0-9TZ]+\.dump$ && -s "$BACKUP_DIR/$2" ]] || fail "找不到有效的資料庫備份。"
    restore_file "$2"
    ;;
  help|-h|--help)
    cat <<'EOF'
用法：cnhcar-recovery <status|start|stop|restart|configure-network|logs|backup|backups|backup-delete|restore>
緊急復原介面；日常部署請使用瀏覽器管理中心。
EOF
    ;;
  *) fail "未知的部署操作。" ;;
esac
