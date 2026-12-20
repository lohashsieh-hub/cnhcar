#!/usr/bin/env python3
import datetime
import fcntl
import hashlib
import http.server
import json
import logging
import os
import pathlib
import re
import shutil
import socket
import socketserver
import stat
import subprocess
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from urllib.parse import unquote


MODE = os.environ.get("CNHCAR_HOST_MODE", "managed")
APP_DIR = pathlib.Path(os.environ.get(
    "APP_REPO_DIR", "/opt/cnhcar/releases" if MODE == "managed" else "/opt/cnhcar-offline"
))
ENV_FILE = pathlib.Path(os.environ.get(
    "APP_ENV_FILE", "/var/lib/cnhcar-manager/app.env" if MODE == "managed" else "/opt/cnhcar-offline/.env"
))
BACKUP_DIR = pathlib.Path(os.environ.get(
    "BACKUP_DIR", "/var/backups/cnhcar" if MODE == "managed" else "/var/backups/cnhcar-offline"
))
PROJECT = "cnhcar" if MODE == "managed" else "cnhcar_offline"
COMPOSE_FILE = APP_DIR / "deploy" / "compose.yml" if MODE == "managed" else APP_DIR / "compose.yml"
SOCKET_PATH = os.environ.get("CNHCAR_HOST_OPS_SOCKET", "/run/cnhcar-ops/ops.sock")
BACKUP_GROUP_ID = int(os.environ.get("CNHCAR_BACKUP_GROUP_ID", "2000"))
FILENAME_PATTERN = re.compile(r"^cnhcar-\d{8}T(?:\d{6}|\d{12})Z\.dump$")
MAX_DATABASE_BACKUP_BYTES = 10 * 1024 * 1024 * 1024
AUDIT_FILE = BACKUP_DIR / "operations.jsonl"
LOCK_FILE = pathlib.Path("/run/lock/cnhcar-maintenance.lock")

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


def fail(message, status=400):
    raise OperationError(message, status)


class OperationError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


@contextmanager
def exclusive_operation():
    LOCK_FILE.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(LOCK_FILE, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            fail("另一項備份、還原或部署正在執行，請稍後再試。", 409)
        yield
    finally:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_UN)
        finally:
            os.close(descriptor)


def run(args, *, input_data=None, timeout=3600, check=True, stdout=None):
    result = subprocess.run(
        args,
        input=input_data,
        stdout=stdout if stdout is not None else subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        check=False,
    )
    if check and result.returncode:
        logging.error("Host operation command failed (%s): %s", result.returncode, args[0])
        raise OperationError("主機作業失敗，請檢查系統服務記錄。", 500)
    return result


def env_values():
    values = {}
    if not ENV_FILE.is_file():
        fail("找不到系統設定檔。", 503)
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key] = value
    return values


def compose(args, **kwargs):
    if not COMPOSE_FILE.is_file():
        fail("找不到系統部署設定，請聯絡系統管理員。", 503)
    return run(
        ["docker", "compose", "--project-name", PROJECT, "--env-file", str(ENV_FILE),
         "-f", str(COMPOSE_FILE), *args],
        **kwargs,
    )


def ensure_storage():
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(BACKUP_DIR, 0o2750)
    os.chown(BACKUP_DIR, 0, BACKUP_GROUP_ID)


def actor_name(value):
    value = str(value or "system-admin").strip()
    if not value or len(value) > 128 or any(ord(char) < 32 for char in value):
        return "system-admin"
    return value


def audit(action, actor, filename="", result="success"):
    entry = {
        "time": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "action": action,
        "actor": actor_name(actor),
        "filename": filename,
        "result": result,
    }
    fd = os.open(AUDIT_FILE, os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o640)
    try:
        os.write(fd, (json.dumps(entry, ensure_ascii=False) + "\n").encode("utf-8"))
    finally:
        os.close(fd)
    os.chown(AUDIT_FILE, 0, BACKUP_GROUP_ID)


def format_backup(path):
    stat = path.stat()
    return {
        "filename": path.name,
        "size": stat.st_size,
        "createdAt": datetime.datetime.fromtimestamp(
            stat.st_mtime, datetime.timezone.utc
        ).astimezone().isoformat(timespec="minutes"),
    }


def list_backups():
    return sorted(
        (format_backup(path) for path in BACKUP_DIR.iterdir() if FILENAME_PATTERN.fullmatch(path.name)
         and path.is_file() and not path.is_symlink()),
        key=lambda item: item["filename"],
        reverse=True,
    )


def create_database_backup(actor):
    ensure_storage()
    destination = BACKUP_DIR / f"cnhcar-{datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')}.dump"
    temporary = destination.with_name(f".{destination.name}.{uuid.uuid4().hex}.tmp")
    try:
        with temporary.open("xb") as output:
            compose(["exec", "-T", "db", "pg_dump", "-U", "postgres", "-d", "cnhcar", "-Fc"],
                    stdout=output)
        if not temporary.stat().st_size:
            raise OperationError("資料庫備份是空檔，已停止操作。", 500)
        os.chmod(temporary, 0o640)
        os.chown(temporary, 0, BACKUP_GROUP_ID)
        os.replace(temporary, destination)
    except Exception:
        temporary.unlink(missing_ok=True)
        audit("database-backup", actor, destination.name, "failed")
        raise
    audit("database-backup", actor, destination.name)
    return format_backup(destination)


def validate_full_database_dump(path):
    with path.open("rb") as dump:
        result = subprocess.run(
            ["docker", "compose", "--project-name", PROJECT, "--env-file", str(ENV_FILE),
             "-f", str(COMPOSE_FILE), "exec", "-T", "db", "pg_restore", "--list"],
            stdin=dump,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=300,
            check=False,
        )
    if result.returncode:
        fail("檔案不是有效的 PostgreSQL custom-format dump，或資料庫服務無法驗證。")
    entries = [
        line for line in result.stdout.decode("utf-8", "replace").splitlines()
        if re.match(r"^\d+;\s", line)
    ]
    table_definitions = [line for line in entries if re.search(r"\sTABLE public \S+", line)]
    table_data = [line for line in entries if re.search(r"\sTABLE DATA public \S+", line)]
    if len(table_definitions) <= 5 or not table_data:
        fail("只接受完整資料庫 dump；僅含基礎資料表資料的 dump 不能用於完整還原。")


def upload_database_backup(handler, actor):
    content_type = handler.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
    if content_type != "application/octet-stream":
        handler.close_connection = True
        fail("上傳內容格式無效。", 415)
    try:
        content_length = int(handler.headers.get("Content-Length", ""))
    except ValueError:
        handler.close_connection = True
        fail("上傳檔案大小無效。")
    if content_length <= 0:
        handler.close_connection = True
        fail("上傳檔案不可為空。")
    if content_length > MAX_DATABASE_BACKUP_BYTES:
        handler.close_connection = True
        fail("資料庫備份檔不可大於 10 GB。", 413)

    timestamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    destination = BACKUP_DIR / f"cnhcar-{timestamp}.dump"
    temporary = BACKUP_DIR / f".{destination.name}.{uuid.uuid4().hex}.upload"
    digest = hashlib.sha256()
    remaining = content_length
    try:
        with temporary.open("xb") as output:
            while remaining:
                chunk = handler.rfile.read(min(1024 * 1024, remaining))
                if not chunk:
                    handler.close_connection = True
                    fail("資料庫備份上傳中斷。")
                output.write(chunk)
                digest.update(chunk)
                remaining -= len(chunk)
            output.flush()
            os.fsync(output.fileno())

        if temporary.stat().st_size != content_length:
            fail("上傳檔案大小與要求內容不一致。")
        validate_full_database_dump(temporary)
        os.chmod(temporary, 0o640)
        os.chown(temporary, 0, BACKUP_GROUP_ID)
        if destination.exists():
            fail("無法建立唯一的資料庫備份檔名，請重試。", 409)
        os.link(temporary, destination)
        temporary.unlink()
    except Exception:
        temporary.unlink(missing_ok=True)
        audit("database-backup-upload", actor, destination.name, "failed")
        raise

    audit("database-backup-upload", actor, destination.name)
    return {**format_backup(destination), "sha256": digest.hexdigest()}


def restore_database(filename, confirmation, actor):
    if confirmation != "RESTORE":
        fail("請輸入 RESTORE 確認資料庫還原。")
    if not FILENAME_PATTERN.fullmatch(filename or ""):
        fail("資料庫備份檔名無效。")
    source = BACKUP_DIR / filename
    source_info = source.lstat() if source.exists() else None
    if source_info is None or not stat.S_ISREG(source_info.st_mode) or source_info.st_size == 0:
        fail("找不到有效的資料庫備份。", 404)

    safety = create_database_backup(actor)
    safety_path = BACKUP_DIR / safety["filename"]
    app_stopped = False
    try:
        compose(["stop", "web", "api"])
        app_stopped = True
        _restore_database_file(source)
        start_app_services()
    except Exception:
        logging.exception("Database restore failed; attempting to recover the pre-restore backup")
        try:
            if not app_stopped:
                compose(["stop", "web", "api"])
            _restore_database_file(safety_path)
            start_app_services()
        except Exception:
            logging.exception("Automatic database recovery failed")
            audit("database-restore", actor, filename, "failed-recovery-required")
            raise OperationError(
                f"資料庫還原失敗，且自動復原未成功；請保留備份 {safety['filename']} 並立即檢查主機。",
                500,
            )
        audit("database-restore", actor, filename, "failed-recovered")
        raise OperationError(
            f"資料庫還原失敗；已用操作前備份 {safety['filename']} 復原目前資料。",
            500,
        )
    audit("database-restore", actor, filename)
    return {"filename": filename, "safetyBackup": safety["filename"]}


def _restore_database_file(source):
    process = subprocess.Popen(
        ["docker", "compose", "--project-name", PROJECT, "--env-file", str(ENV_FILE),
         "-f", str(COMPOSE_FILE), "exec", "-T", "db", "pg_restore", "-U", "postgres",
         "-d", "cnhcar", "--clean", "--if-exists", "--no-owner", "--exit-on-error"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        with source.open("rb") as backup:
            shutil.copyfileobj(backup, process.stdin)
        process.stdin.close()
        process.stdin = None
        _stdout, stderr = process.communicate(timeout=3600)
    except Exception:
        process.kill()
        process.communicate()
        raise
    if process.returncode:
        logging.error("Database restore command failed: %s", stderr.decode("utf-8", "replace")[-2000:])
        raise OperationError("資料庫還原失敗，請檢查系統服務記錄。", 500)


def wait_healthy():
    values = env_values()
    bind_address = values.get("APP_BIND_ADDRESS", "127.0.0.1")
    if bind_address in ("0.0.0.0", "::"):
        bind_address = "127.0.0.1"
    port = values.get("APP_PORT", "80")
    import urllib.error
    import urllib.request
    url = f"http://{bind_address}:{port}/api/health"
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=3) as response:
                if response.status == 200:
                    return
        except (urllib.error.URLError, TimeoutError):
            time.sleep(2)
    raise OperationError("服務在還原後未通過健康檢查。", 500)


def wait_api_healthy():
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        container = compose(["ps", "-q", "api"], check=False).stdout.decode("utf-8").strip()
        if container:
            result = run(["docker", "inspect", "--format", "{{.State.Health.Status}}", container], check=False)
            state = result.stdout.decode("utf-8", "replace").strip()
            if state == "healthy":
                return
            if state == "unhealthy":
                break
        time.sleep(2)
    raise OperationError("API 服務在還原後未通過健康檢查。", 500)


def start_app_services(*, start_database=True, use_existing_images=False):
    if start_database:
        compose(["up", "-d", "db"], timeout=3600)
    api_command = ["up", "-d", "--no-deps"]
    if use_existing_images:
        api_command.append("--no-build")
    compose([*api_command, "api"], timeout=3600)
    wait_api_healthy()
    web_command = ["up", "-d", "--no-deps"]
    if use_existing_images:
        web_command.append("--no-build")
    compose([*web_command, "web"], timeout=3600)
    wait_healthy()


def system_version():
    if MODE == "offline":
        values = env_values()
        return values.get("OFFLINE_VERSION", "unknown")
    result = run(["git", "-C", str(APP_DIR), "describe", "--tags", "--exact-match", "HEAD"], check=False)
    if result.returncode == 0:
        return result.stdout.decode("utf-8", "replace").strip()
    return run(["git", "-C", str(APP_DIR), "rev-parse", "--short", "HEAD"], check=False).stdout.decode("ascii", "replace").strip() or "unknown"


def remove_backup(filename):
    if FILENAME_PATTERN.fullmatch(filename or ""):
        path = BACKUP_DIR / filename
        if path.is_file() and not path.is_symlink():
            path.unlink()
            return True
        return False
    fail("備份檔名無效。")


class UnixHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    address_family = socket.AF_UNIX
    daemon_threads = True


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "CNHCARHostOps"

    def log_message(self, fmt, *args):
        logging.info("host-ops " + fmt, *args)

    def send_json(self, status, value):
        body = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        self.wfile.flush()

    def read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length > 65536:
            fail("要求內容過大。", 413)
        try:
            return json.loads(self.rfile.read(length) or b"{}")
        except (ValueError, UnicodeDecodeError):
            fail("要求內容格式無效。")

    def do_GET(self):
        try:
            ensure_storage()
            if self.path == "/status":
                self.send_json(200, {
                    "mode": MODE,
                    "version": system_version(),
                })
            elif self.path == "/backups/database":
                self.send_json(200, {"backups": list_backups()})
            elif self.path == "/audit":
                entries = []
                if AUDIT_FILE.is_file():
                    for line in AUDIT_FILE.read_text(encoding="utf-8").splitlines()[-200:]:
                        try:
                            entries.append(json.loads(line))
                        except ValueError:
                            continue
                self.send_json(200, {"entries": list(reversed(entries))})
            else:
                self.send_json(404, {"message": "找不到操作項目。"})
        except OperationError as error:
            self.send_json(error.status, {"message": str(error)})
        except Exception:
            logging.exception("Host operation request failed")
            self.send_json(500, {"message": "主機作業失敗，請檢查系統服務記錄。"})

    def do_POST(self):
        try:
            ensure_storage()
            if self.path == "/backups/database/upload":
                actor = actor_name(unquote(self.headers.get("X-CNHCAR-Actor", "")))
                with exclusive_operation():
                    result = upload_database_backup(self, actor)
                self.send_json(201, result)
                return
            body = self.read_json()
            actor = actor_name(body.get("actor"))
            if self.path == "/backups/database":
                with exclusive_operation():
                    result = create_database_backup(actor)
                self.send_json(201, result)
            elif self.path == "/backups/database/restore":
                filename = body.get("filename", "")
                if body.get("confirmation") != "RESTORE":
                    fail("請輸入 RESTORE 確認資料庫還原。")
                source = BACKUP_DIR / filename
                if (not FILENAME_PATTERN.fullmatch(filename)
                        or not source.is_file() or source.is_symlink()):
                    fail("找不到有效的資料庫備份。", 404)
                operation_id = uuid.uuid4().hex
                audit("database-restore", actor, filename, "started")
                lock_context = exclusive_operation()
                lock_context.__enter__()
                self.send_json(202, {"operationId": operation_id})
                threading.Thread(
                    target=self.run_database_restore,
                    args=(filename, actor, lock_context),
                    name=f"db-restore-{operation_id[:8]}",
                    daemon=True,
                ).start()
            elif self.path == "/backups/delete":
                filename = body.get("filename", "")
                with exclusive_operation():
                    deleted = remove_backup(filename)
                audit("backup-delete", actor, filename, "success" if deleted else "not-found")
                self.send_json(200, {"deleted": deleted})
            elif self.path == "/audit":
                action = body.get("action", "")
                result = body.get("result", "success")
                filename = body.get("filename", "")
                if action not in ("database-backup-upload", "database-restore", "backup-delete"):
                    fail("操作紀錄類型無效。")
                if len(str(filename)) > 180 or any(ord(char) < 32 for char in str(filename)):
                    fail("操作紀錄檔名無效。")
                audit(action, actor, filename, str(result)[:80])
                self.send_json(201, {"recorded": True})
            else:
                self.send_json(404, {"message": "找不到操作項目。"})
        except OperationError as error:
            self.send_json(error.status, {"message": str(error)})
        except Exception:
            logging.exception("Host operation request failed")
            self.send_json(500, {"message": "主機作業失敗，請檢查系統服務記錄。"})

    def run_database_restore(self, filename, actor, lock_context):
        try:
            restore_database(filename, "RESTORE", actor)
        except Exception:
            logging.exception("Queued database restore failed")
        finally:
            lock_context.__exit__(None, None, None)

def main():
    ensure_storage()
    socket_path = pathlib.Path(SOCKET_PATH)
    socket_path.parent.mkdir(parents=True, exist_ok=True)
    os.chown(socket_path.parent, 0, BACKUP_GROUP_ID)
    os.chmod(socket_path.parent, 0o750)
    if socket_path.exists():
        socket_path.unlink()
    server = UnixHTTPServer(str(socket_path), Handler)
    os.chmod(socket_path, 0o660)
    os.chown(socket_path, 0, BACKUP_GROUP_ID)
    logging.info("CNHCAR host operations ready (%s)", MODE)
    server.serve_forever()


if __name__ == "__main__":
    if len(sys.argv) == 6 and sys.argv[1] == "--audit":
        ensure_storage()
        audit(sys.argv[2], sys.argv[4], sys.argv[3], sys.argv[5])
    else:
        main()
