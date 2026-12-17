#!/usr/bin/env bash
set -Eeuo pipefail

APP_REPO_DIR=/opt/cnhcar/releases
APP_ENV_FILE=/var/lib/cnhcar-manager/app.env
BACKUP_DIR=/var/backups/cnhcar
MANAGE=/opt/cnhcar/control/deploy/manage.sh
export APP_REPO_DIR APP_ENV_FILE BACKUP_DIR

fail() { printf '拒絕操作：%s\n' "$1" >&2; exit 2; }
line="${SSH_ORIGINAL_COMMAND:-}"
read -r root_command action arg1 arg2 arg3 extra <<< "$line"
[[ "$root_command" == cnhcar && -z "${extra:-}" ]] || fail '命令格式錯誤或參數過多'

case "$action" in
  status|start|stop|restart)
    [[ -z "$arg1" && -z "$arg2" ]] || fail '此操作不接受參數'
    exec bash "$MANAGE" "$action"
    ;;
  backup)
    [[ "$arg1" =~ ^[A-Za-z0-9+/=]{4,512}$ && -z "$arg2" && -z "$arg3" ]] || fail '備份操作參數錯誤'
    export CNHCAR_ACTOR
    CNHCAR_ACTOR="$(printf '%s' "$arg1" | base64 -d)"
    exec bash "$MANAGE" backup
    ;;
  deploy)
    [[ "$arg1" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && -z "$arg2" ]] || fail '版本格式錯誤'
    exec bash "$MANAGE" update "$arg1"
    ;;
  logs)
    [[ "$arg1" =~ ^(db|migrate|api|web)$ && -z "$arg2" ]] || fail '服務名稱錯誤'
    exec bash "$MANAGE" logs "$arg1"
    ;;
  backups)
    [[ -z "$arg1" && -z "$arg2" ]] || fail '此操作不接受參數'
    find "$BACKUP_DIR" -maxdepth 1 -type f -name 'cnhcar-*.dump' -printf '%f\t%s\t%TY-%Tm-%Td %TH:%TM\n' | sort -r
    ;;
  backup-download)
    [[ "$arg1" =~ ^cnhcar-[0-9TZ]+\.dump$ && -z "$arg2" ]] || fail '備份檔名錯誤'
    [[ -s "$BACKUP_DIR/$arg1" ]] || fail '找不到備份檔'
    exec cat -- "$BACKUP_DIR/$arg1"
    ;;
  restore)
    [[ "$arg1" =~ ^cnhcar-[0-9TZ]+\.dump$ && "$arg2" == RESTORE && "$arg3" =~ ^[A-Za-z0-9+/=]{4,512}$ ]] || fail '還原確認或備份檔名錯誤'
    export CNHCAR_ACTOR
    CNHCAR_ACTOR="$(printf '%s' "$arg3" | base64 -d)"
    exec bash "$MANAGE" restore "$arg1"
    ;;
  backup-delete)
    [[ "$arg1" =~ ^cnhcar-[0-9TZ]+\.dump$ && "$arg2" =~ ^[A-Za-z0-9+/=]{4,512}$ && -z "$arg3" ]] || fail '刪除備份參數錯誤'
    export CNHCAR_ACTOR
    CNHCAR_ACTOR="$(printf '%s' "$arg2" | base64 -d)"
    exec bash "$MANAGE" backup-delete "$arg1"
    ;;
  configure-network)
    [[ "$arg1" =~ ^[0-9]{2,5}$ && ( "$arg1" == 80 || "$arg1" -ge 1024 ) && "$arg1" -le 65535 ]] || fail '連接埠錯誤'
    [[ "$arg3" == - || "$arg3" =~ ^http://[A-Za-z0-9.,:-]+$ ]] || fail '其他網址錯誤'
    origins="$arg2"
    [[ "$arg3" == - ]] || origins="$origins,$arg3"
    IFS=',' read -r -a origin_list <<< "$origins"
    for origin in "${origin_list[@]}"; do
      [[ "$origin" =~ ^http://([A-Za-z0-9.-]+)(:([0-9]{1,5}))?$ ]] || fail '網址 origin 格式錯誤'
      origin_port="${BASH_REMATCH[3]:-80}"
      [[ "$origin_port" == "$arg1" ]] || fail '網址 port 必須與系統 port 相同'
    done
    old_config="$(mktemp)"
    cp -p "$APP_ENV_FILE" "$old_config"
    temp="${APP_ENV_FILE}.tmp"
    awk -F= '$1 != "APP_PORT" && $1 != "APP_ORIGINS" { print }' "$APP_ENV_FILE" > "$temp"
    printf 'APP_PORT=%s\nAPP_ORIGINS=%s\n' "$arg1" "$origins" >> "$temp"
    chmod 0600 "$temp"
    mv "$temp" "$APP_ENV_FILE"
    if bash "$MANAGE" configure-network; then rm -f "$old_config"; else mv "$old_config" "$APP_ENV_FILE"; bash "$MANAGE" configure-network || true; exit 1; fi
    ;;
  *) fail '不允許的操作' ;;
esac
