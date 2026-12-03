#!/usr/bin/env bash
set -Eeuo pipefail

APP_REPO_DIR="${APP_REPO_DIR:-/opt/cnhcar/releases}"
APP_ENV_FILE="${APP_ENV_FILE:-/var/lib/cnhcar-manager/app.env}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/cnhcar}"
CONTROL_REPO_DIR="${CONTROL_REPO_DIR:-/opt/cnhcar/control}"
COMPOSE_FILE="$APP_REPO_DIR/deploy/compose.yml"
KEEP_BACKUPS=7

fail() { printf '錯誤：%s\n' "$*" >&2; exit 1; }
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
latest_backups() { find "$BACKUP_DIR" -maxdepth 1 -type f -name 'cnhcar-*.dump' -printf '%f\n' 2>/dev/null | sort -r; }
prune_backups() {
  mapfile -t backups < <(latest_backups)
  for old in "${backups[@]:$KEEP_BACKUPS}"; do rm -f -- "$BACKUP_DIR/$old"; done
}
create_backup() {
  local stamp destination
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  destination="$BACKUP_DIR/cnhcar-$stamp.dump"
  install -d -m 0700 "$BACKUP_DIR"
  compose exec -T db pg_dump -U postgres -d cnhcar -Fc > "$destination" || { rm -f -- "$destination"; fail "資料庫備份失敗，作業已停止。"; }
  [[ -s "$destination" ]] || fail "資料庫備份是空檔，作業已停止。"
  chmod 0600 "$destination"
  printf '%s\n' "$destination"
}
restore_file() {
  local filename="$1" backup="$BACKUP_DIR/$1"
  [[ "$filename" =~ ^cnhcar-[0-9TZ]+\.dump$ && -s "$backup" ]] || fail "找不到有效的資料庫備份。"
  compose stop web api >/dev/null 2>&1 || true
  cat "$backup" | compose exec -T db pg_restore -U postgres -d cnhcar --clean --if-exists --no-owner --exit-on-error || return 1
  compose up -d
  wait_healthy
}
validate_tag() {
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$ ]] || fail "版本標籤格式錯誤。"
  git -C "$APP_REPO_DIR" rev-parse -q --verify "refs/tags/$1^{commit}" >/dev/null || fail "GitHub 中找不到版本標籤 $1。"
}
install_release() {
  local tag="$1"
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
  git -C "$APP_REPO_DIR" fetch --tags --prune origin
  validate_tag "$tag"
  previous="$(git -C "$APP_REPO_DIR" rev-parse HEAD)"
  [[ "$(git -C "$APP_REPO_DIR" rev-parse "refs/tags/$tag^{commit}")" != "$previous" ]] || { printf '目前已是 %s。\n' "$tag"; return 0; }
  compose stop web api >/dev/null
  backup="$(create_backup)"
  git -C "$APP_REPO_DIR" checkout --detach "refs/tags/$tag"
  if compose up -d --build && wait_healthy; then
    prune_backups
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
    update_release "$2"
    ;;
  start)
    require_config
    compose up -d --build
    wait_healthy
    ;;
  stop)
    require_config
    compose stop
    ;;
  restart)
    require_config
    compose restart
    wait_healthy
    ;;
  configure-network)
    require_config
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
    create_backup
    prune_backups
    ;;
  restore)
    require_config
    [[ $# -eq 2 ]] || fail "用法：manage.sh restore <backup-file>"
    restore_file "$2"
    ;;
  help|-h|--help)
    cat <<'EOF'
用法：cnhcar-recovery <status|start|stop|restart|configure-network|logs|backup|restore>
緊急復原介面；日常部署請使用瀏覽器管理中心。
EOF
    ;;
  *) fail "未知的部署操作。" ;;
esac
