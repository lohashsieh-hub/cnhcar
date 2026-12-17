#!/usr/bin/env python3
import datetime
import fcntl
import hashlib
import hmac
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
import tarfile
import tempfile
import threading
import time
import uuid
import secrets
from contextlib import contextmanager


MODE = os.environ.get("CNHCAR_HOST_MODE", "managed")
APP_DIR = pathlib.Path(os.environ.get(
    "APP_REPO_DIR", "/opt/cnhcar/releases" if MODE == "managed" else "/opt/cnhcar-offline"
))
ENV_FILE = pathlib.Path(os.environ.get(
    "APP_ENV_FILE", "/var/lib/cnhcar-manager/app.env" if MODE == "managed" else "/opt/cnhcar-offline/.env"
))
STATE_DIR = pathlib.Path(os.environ.get(
    "STATE_DIR", "/var/lib/cnhcar-manager" if MODE == "managed" else "/var/lib/cnhcar-offline"
))
BACKUP_DIR = pathlib.Path(os.environ.get(
    "BACKUP_DIR", "/var/backups/cnhcar" if MODE == "managed" else "/var/backups/cnhcar-offline"
))
SYSTEM_BACKUP_DIR = BACKUP_DIR / "system"
PROJECT = "cnhcar" if MODE == "managed" else "cnhcar_offline"
COMPOSE_FILE = APP_DIR / "deploy" / "compose.yml" if MODE == "managed" else APP_DIR / "compose.yml"
INSTALLATION_ID_FILE = STATE_DIR / "installation-id"
BACKUP_SIGNING_KEY_FILE = STATE_DIR / "backup-signing-key"
SOCKET_PATH = os.environ.get("CNHCAR_HOST_OPS_SOCKET", "/run/cnhcar-ops/ops.sock")
BACKUP_GROUP_ID = int(os.environ.get("CNHCAR_BACKUP_GROUP_ID", "2000"))
FILENAME_PATTERN = re.compile(r"^cnhcar-\d{8}T(?:\d{6}|\d{12})Z\.dump$")
SYSTEM_PATTERN = re.compile(r"^cnhcar-system-[0-9TZ]+\.enc$")
RAW_SYSTEM_PATTERN = re.compile(r"^\.system-[A-Za-z0-9-]+\.tar\.gz$")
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
    SYSTEM_BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(SYSTEM_BACKUP_DIR, 0o2770)
    os.chown(SYSTEM_BACKUP_DIR, 0, BACKUP_GROUP_ID)
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    if not INSTALLATION_ID_FILE.is_file():
        temp = INSTALLATION_ID_FILE.with_suffix(".tmp")
        temp.write_text(str(uuid.uuid4()) + "\n", encoding="ascii")
        os.chmod(temp, 0o600)
        os.replace(temp, INSTALLATION_ID_FILE)
    os.chown(INSTALLATION_ID_FILE, 0, BACKUP_GROUP_ID)
    if not BACKUP_SIGNING_KEY_FILE.exists():
        try:
            descriptor = os.open(
                BACKUP_SIGNING_KEY_FILE,
                os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0),
                0o600,
            )
        except FileExistsError:
            pass
        else:
            with os.fdopen(descriptor, "wb") as key_file:
                key_file.write(secrets.token_bytes(32))
                key_file.flush()
                os.fsync(key_file.fileno())


def signing_key():
    info = BACKUP_SIGNING_KEY_FILE.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
        fail("系統備份簽章金鑰權限不安全。", 500)
    if info.st_size != 32:
        fail("系統備份簽章金鑰格式無效。", 500)
    return BACKUP_SIGNING_KEY_FILE.read_bytes()


def file_sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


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


def list_backups(kind):
    if kind == "database":
        directory = BACKUP_DIR
        pattern = FILENAME_PATTERN
    elif kind == "system":
        directory = SYSTEM_BACKUP_DIR
        pattern = SYSTEM_PATTERN
    else:
        fail("備份類型無效。")
    return sorted(
        (format_backup(path) for path in directory.iterdir() if pattern.fullmatch(path.name)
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


def image_names():
    result = compose(["config", "--images"])
    names = sorted(set(line.strip() for line in result.stdout.decode("utf-8").splitlines() if line.strip()))
    if not names:
        fail("找不到目前系統使用的程式映像。", 500)
    for name in names:
        run(["docker", "image", "inspect", name])
    return names


def create_system_archive(actor):
    ensure_storage()
    temp_root = pathlib.Path(tempfile.mkdtemp(prefix=".system-work-", dir=SYSTEM_BACKUP_DIR))
    archive_path = SYSTEM_BACKUP_DIR / f".system-{uuid.uuid4().hex}.tar.gz"
    try:
        compose_copy = temp_root / "compose.yml"
        shutil.copyfile(COMPOSE_FILE, compose_copy)
        config_copy = temp_root / "config.env"
        shutil.copyfile(ENV_FILE, config_copy)
        os.chmod(config_copy, 0o600)
        installation_id = INSTALLATION_ID_FILE.read_text(encoding="ascii").strip()
        images = image_names()
        image_archive = temp_root / "images.tar"
        run(["docker", "image", "save", "-o", str(image_archive), *images], timeout=3600)
        manifest = {
            "format": 1,
            "mode": MODE,
            "installationId": installation_id,
            "version": system_version(),
            "images": images,
            "sha256": {
                "compose.yml": file_sha256(compose_copy),
                "config.env": file_sha256(config_copy),
                "images.tar": file_sha256(image_archive),
            },
            "createdAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        }
        signature = hmac.new(
            signing_key(),
            json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        manifest["signature"] = signature
        (temp_root / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False) + "\n", encoding="utf-8")
        with tarfile.open(archive_path, "w:gz") as archive:
            for name in ("manifest.json", "compose.yml", "config.env", "images.tar"):
                archive.add(temp_root / name, arcname=name)
        os.chmod(archive_path, 0o640)
        os.chown(archive_path, 0, BACKUP_GROUP_ID)
    except Exception:
        archive_path.unlink(missing_ok=True)
        audit("system-backup", actor, "", "failed")
        raise
    finally:
        shutil.rmtree(temp_root, ignore_errors=True)
    return {"filename": archive_path.name}


def read_safe_archive(path):
    allowed = {"manifest.json", "compose.yml", "config.env", "images.tar"}
    extracted = pathlib.Path(tempfile.mkdtemp(prefix=".system-restore-", dir=SYSTEM_BACKUP_DIR))
    try:
        with tarfile.open(path, "r:gz") as archive:
            members = archive.getmembers()
            if len(members) != len(allowed) or {member.name for member in members} != allowed:
                fail("系統備份內容不完整或格式不支援。")
            for member in members:
                if not member.isfile() or member.name not in allowed or member.size > 20 * 1024 * 1024 * 1024:
                    fail("系統備份內容不安全或超過大小限制。")
                source = archive.extractfile(member)
                if source is None:
                    fail("無法讀取系統備份內容。")
                destination = extracted / member.name
                with destination.open("xb") as output:
                    shutil.copyfileobj(source, output)
        manifest = json.loads((extracted / "manifest.json").read_text(encoding="utf-8"))
        if manifest.get("format") != 1 or manifest.get("mode") != MODE:
            fail("這份系統備份不適用於目前的安裝類型。")
        installation_id = INSTALLATION_ID_FILE.read_text(encoding="ascii").strip()
        if manifest.get("installationId") != installation_id:
            fail("這份系統備份來自另一套安裝，為避免覆蓋錯誤系統，已停止還原。")
        if not isinstance(manifest.get("images"), list) or not manifest["images"]:
            fail("系統備份缺少程式映像資料。")
        signature = manifest.get("signature")
        unsigned_manifest = {key: value for key, value in manifest.items() if key != "signature"}
        expected = hmac.new(
            signing_key(),
            json.dumps(unsigned_manifest, sort_keys=True, separators=(",", ":")).encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        if not isinstance(signature, str) or not hmac.compare_digest(signature, expected):
            fail("系統備份簽章驗證失敗，檔案可能已被更動。")
        hashes = manifest.get("sha256", {})
        for name in ("compose.yml", "config.env", "images.tar"):
            if hashes.get(name) != file_sha256(extracted / name):
                fail("系統備份檔案校驗失敗，檔案可能已損壞。")
        return extracted, manifest
    except Exception:
        shutil.rmtree(extracted, ignore_errors=True)
        raise


def write_env_preserving_database(backup_env, current_env):
    current_values = {}
    for line in current_env.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            key, value = line.split("=", 1)
            current_values[key] = value
    lines = []
    seen = set()
    for line in backup_env.read_text(encoding="utf-8").splitlines():
        if "=" not in line or line.lstrip().startswith("#"):
            lines.append(line)
            continue
        key, _value = line.split("=", 1)
        if key in ("DB_PASSWORD", "DATABASE_URL") and key in current_values:
            value = current_values[key]
            if key == "DATABASE_URL" and "DB_PASSWORD" in current_values:
                value = f"postgresql://postgres:{current_values['DB_PASSWORD']}@db:5432/cnhcar"
            lines.append(f"{key}={value}")
        else:
            lines.append(line)
        seen.add(key)
    for key in ("DB_PASSWORD", "DATABASE_URL"):
        if key not in seen and key in current_values:
            value = current_values[key]
            if key == "DATABASE_URL" and "DB_PASSWORD" in current_values:
                value = f"postgresql://postgres:{current_values['DB_PASSWORD']}@db:5432/cnhcar"
            lines.append(f"{key}={value}")
    return "\n".join(lines) + "\n"


def apply_system_archive(archive_path):
    extracted, manifest = read_safe_archive(archive_path)
    staged_compose = APP_DIR / f".compose.restore-{uuid.uuid4().hex}.yml"
    staged_env = ENV_FILE.with_name(f".{ENV_FILE.name}.restore-{uuid.uuid4().hex}")
    current_compose = COMPOSE_FILE.read_bytes()
    current_env = ENV_FILE.read_bytes()
    current_compose_path = APP_DIR / f".compose.rollback-{uuid.uuid4().hex}.yml"
    current_env_path = ENV_FILE.with_name(f".{ENV_FILE.name}.rollback-{uuid.uuid4().hex}")
    try:
        run(["docker", "image", "load", "-i", str(extracted / "images.tar")], timeout=3600)
        staged_compose.write_bytes((extracted / "compose.yml").read_bytes())
        staged_env.write_text(
            write_env_preserving_database(extracted / "config.env", ENV_FILE),
            encoding="utf-8",
        )
        os.chmod(staged_env, 0o600)
        current_compose_path.write_bytes(current_compose)
        current_env_path.write_bytes(current_env)
        os.chmod(current_env_path, 0o600)

        compose(["stop", "web", "api"])
        os.replace(staged_compose, COMPOSE_FILE)
        os.replace(staged_env, ENV_FILE)
        start_app_services(start_database=False, use_existing_images=True)
    except Exception:
        logging.exception("System restore failed; attempting to restore the previous application")
        try:
            compose(["stop", "web", "api"])
            os.replace(current_compose_path, COMPOSE_FILE)
            os.replace(current_env_path, ENV_FILE)
            start_app_services(start_database=False)
        except Exception:
            logging.exception("Automatic system recovery failed")
            raise OperationError("系統還原失敗，且自動復原未成功；請聯絡主機管理員。", 500)
        raise OperationError("系統還原失敗；已自動恢復操作前的程式與設定。", 500)
    finally:
        staged_compose.unlink(missing_ok=True)
        staged_env.unlink(missing_ok=True)
        current_compose_path.unlink(missing_ok=True)
        current_env_path.unlink(missing_ok=True)
        shutil.rmtree(extracted, ignore_errors=True)
    return manifest


def remove_backup(filename):
    if FILENAME_PATTERN.fullmatch(filename or ""):
        path = BACKUP_DIR / filename
        if path.is_file() and not path.is_symlink():
            path.unlink()
            return True
        return False
    if SYSTEM_PATTERN.fullmatch(filename or ""):
        path = SYSTEM_BACKUP_DIR / filename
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
                    "installationId": INSTALLATION_ID_FILE.read_text(encoding="ascii").strip(),
                })
            elif self.path == "/backups/database":
                self.send_json(200, {"backups": list_backups("database")})
            elif self.path == "/backups/system":
                self.send_json(200, {"backups": list_backups("system")})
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
            elif self.path == "/backups/system/archive":
                with exclusive_operation():
                    result = create_system_archive(actor)
                self.send_json(201, result)
            elif self.path == "/backups/system/restore":
                filename = body.get("filename", "")
                rollback = body.get("rollbackFilename", "")
                if not RAW_SYSTEM_PATTERN.fullmatch(filename) or not RAW_SYSTEM_PATTERN.fullmatch(rollback):
                    fail("系統備份檔名無效。")
                source = SYSTEM_BACKUP_DIR / filename
                rollback_path = SYSTEM_BACKUP_DIR / rollback
                if (not source.is_file() or source.is_symlink()
                        or not rollback_path.is_file() or rollback_path.is_symlink()):
                    fail("找不到系統備份檔。", 404)
                operation_id = uuid.uuid4().hex
                audit("system-restore", actor, pathlib.Path(filename).name, "started")
                lock_context = exclusive_operation()
                lock_context.__enter__()
                self.send_json(202, {"operationId": operation_id})
                threading.Thread(
                    target=self.run_system_restore,
                    args=(source, rollback_path, actor, operation_id, lock_context),
                    name=f"system-restore-{operation_id[:8]}",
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
                if action not in ("system-backup", "system-restore", "database-restore", "backup-delete"):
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

    def run_system_restore(self, source, rollback_path, actor, operation_id, lock_context):
        try:
            manifest = apply_system_archive(source)
            audit("system-restore", actor, source.name, f"success:{manifest.get('version', '')}")
        except Exception:
            logging.exception("System restore failed; restoring the pre-restore snapshot")
            try:
                apply_system_archive(rollback_path)
            except Exception:
                logging.exception("System recovery snapshot could not be restored")
                audit("system-restore", actor, source.name, "failed-recovery-required")
            else:
                audit("system-restore", actor, source.name, "failed-recovered")
        finally:
            source.unlink(missing_ok=True)
            rollback_path.unlink(missing_ok=True)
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
