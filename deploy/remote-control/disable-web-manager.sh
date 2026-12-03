#!/usr/bin/env bash
set -Eeuo pipefail

COMPOSE_FILE=/opt/cnhcar/control/deploy/manager-compose.yml
ENV_FILE=/var/lib/cnhcar-manager/manager.env
[[ "$EUID" -eq 0 ]] || { echo 'Run with sudo.' >&2; exit 1; }
[[ -r "$ENV_FILE" && -r "$COMPOSE_FILE" ]] || { echo 'Ubuntu manager installation was not found.' >&2; exit 1; }
docker compose --project-name cnhcar-manager --env-file "$ENV_FILE" -f "$COMPOSE_FILE" down
echo 'Ubuntu web manager stopped and removed. The application, database, app settings, and backup files were preserved.'
