#!/usr/bin/env bash
set -Eeuo pipefail

PUBLIC_KEY_FILE="${1:-}"
[[ "$EUID" -eq 0 ]] || { echo '請使用 sudo 執行。' >&2; exit 1; }
[[ -r "$PUBLIC_KEY_FILE" ]] || { echo '請提供 Windows 本機管理中心的 SSH 公鑰檔案路徑。' >&2; exit 1; }
read -r key_type key_data key_comment < "$PUBLIC_KEY_FILE"
[[ "$key_type" =~ ^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256)$ && "$key_data" =~ ^[A-Za-z0-9+/=]+$ ]] || { echo 'SSH 公鑰格式無效。' >&2; exit 1; }

id cnhcar-deploy >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash cnhcar-deploy
install -d -o cnhcar-deploy -g cnhcar-deploy -m 0700 /home/cnhcar-deploy/.ssh
install -o root -g root -m 0755 "$(dirname "$0")/gateway.sh" /usr/local/sbin/cnhcar-remote-gateway
printf 'Defaults:cnhcar-deploy env_keep += "SSH_ORIGINAL_COMMAND"\ncnhcar-deploy ALL=(root) NOPASSWD: /usr/local/sbin/cnhcar-remote-gateway\n' > /etc/sudoers.d/cnhcar-deploy
chmod 0440 /etc/sudoers.d/cnhcar-deploy
visudo -cf /etc/sudoers.d/cnhcar-deploy >/dev/null
printf 'command="sudo -n /usr/local/sbin/cnhcar-remote-gateway",restrict %s %s\n' "$key_type" "$key_data" > /home/cnhcar-deploy/.ssh/authorized_keys
chown cnhcar-deploy:cnhcar-deploy /home/cnhcar-deploy/.ssh/authorized_keys
chmod 0600 /home/cnhcar-deploy/.ssh/authorized_keys
echo '受限部署 SSH 已安裝。請從 Windows 端首次連線並核對 Ubuntu SSH 主機指紋。'
