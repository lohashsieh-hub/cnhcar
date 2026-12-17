import { createCipheriv, createDecipheriv, randomBytes, scrypt as callbackScrypt } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, open, rename, stat, unlink } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';

const scrypt = promisify(callbackScrypt);
const backupDirectory = process.env.CNHCAR_BACKUP_DIR || '/var/backups/cnhcar';
const systemBackupDirectory = path.join(backupDirectory, 'system');
const hostOpsSocket = process.env.CNHCAR_HOST_OPS_SOCKET || '/run/cnhcar-ops/ops.sock';
const databaseBackupName = /^cnhcar-\d{8}T(?:\d{6}|\d{12})Z\.dump$/;
const systemBackupName = /^cnhcar-system-\d{8}T\d{12}Z\.enc$/;
const rawSystemBackupName = /^\.system-[A-Za-z0-9-]+\.tar\.gz$/;
const systemMagic = Buffer.from('CNHCSY01');
const headerSize = 52;
const tagOffset = 36;

function isValidPassphrase(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 256;
}

function timestamp() {
  const now = new Date();
  const base = now.toISOString().replace(/[-:]/g, '').slice(0, 15);
  const suffix = String(randomBytes(4).readUInt32BE() % 1000000).padStart(6, '0');
  return `${base}${suffix}Z`;
}

function validBackupName(filename) {
  return databaseBackupName.test(filename || '') || systemBackupName.test(filename || '');
}

function backupPath(filename) {
  if (!validBackupName(filename)) throw new Error('備份檔名無效。');
  return path.join(systemBackupName.test(filename) ? systemBackupDirectory : backupDirectory, filename);
}

function hostOps(method, endpoint, payload = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      socketPath: hostOpsSocket,
      path: endpoint,
      method,
      headers: { 'Content-Type': 'application/json' },
    }, (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > 5 * 1024 * 1024) {
          response.destroy(new Error('主機操作回應過大。'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { reject(new Error('主機操作回應格式無效。')); return; }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const error = new Error(body.message || `主機操作失敗（${response.statusCode}）。`);
          error.statusCode = response.statusCode;
          reject(error);
          return;
        }
        resolve(body);
      });
    });
    request.on('error', (error) => {
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') {
        reject(new Error('系統維護服務尚未安裝或未啟動。請先更新伺服器的管理程式。'));
        return;
      }
      reject(error);
    });
    request.end(JSON.stringify(payload));
  });
}

async function deriveKey(passphrase, salt) {
  return scrypt(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

export async function encryptArchive(sourcePath, destinationPath, passphrase) {
  if (!isValidPassphrase(passphrase)) throw new Error('請輸入至少 8 個字元的備份密碼。');
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveKey(passphrase, salt);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const temporary = `${destinationPath}.${randomBytes(8).toString('hex')}.tmp`;
  const header = Buffer.concat([systemMagic, salt, iv, Buffer.alloc(16)]);
  try {
    const headerFile = await open(temporary, 'wx', 0o600);
    try { await headerFile.writeFile(header); }
    finally { await headerFile.close(); }
    await pipeline(createReadStream(sourcePath), cipher, createWriteStream(temporary, { flags: 'a' }));
    const handle = await open(temporary, 'r+');
    try { await handle.write(cipher.getAuthTag(), 0, 16, tagOffset); }
    finally { await handle.close(); }
    await chmod(temporary, 0o640);
    await rename(temporary, destinationPath);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export async function decryptArchive(sourcePath, destinationPath, passphrase) {
  if (!isValidPassphrase(passphrase)) throw new Error('請輸入建立備份時設定的密碼。');
  const fileStat = await lstat(sourcePath);
  if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size <= headerSize) {
    throw new Error('系統備份檔案不完整。');
  }
  const handle = await open(sourcePath, 'r');
  const header = Buffer.alloc(headerSize);
  try {
    const { bytesRead } = await handle.read(header, 0, headerSize, 0);
    if (bytesRead !== headerSize || !header.subarray(0, 8).equals(systemMagic)) {
      throw new Error('系統備份格式不支援或檔案已損壞。');
    }
  } finally { await handle.close(); }
  const key = await deriveKey(passphrase, header.subarray(8, 24));
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(24, 36));
  decipher.setAuthTag(header.subarray(tagOffset, headerSize));
  const temporary = `${destinationPath}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    const encrypted = createReadStream(sourcePath, { start: headerSize });
    await pipeline(encrypted, decipher, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
    await rename(temporary, destinationPath);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    if (error.code === 'ERR_OSSL_EVP_BAD_DECRYPT' || /authenticate|bad decrypt/i.test(error.message || '')) {
      throw new Error('備份密碼錯誤，或備份檔案已損壞。');
    }
    throw error;
  }
}

async function removeRawFile(filename) {
  if (!rawSystemBackupName.test(filename || '')) return;
  await unlink(path.join(systemBackupDirectory, filename)).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

export async function listAdminBackups() {
  const [database, system] = await Promise.all([
    hostOps('GET', '/backups/database'),
    hostOps('GET', '/backups/system'),
  ]);
  return { database: database.backups, system: system.backups };
}

export function listAdminOperations() {
  return hostOps('GET', '/audit');
}

export async function createDatabaseBackup(actor) {
  return hostOps('POST', '/backups/database', { actor });
}

export async function restoreDatabaseBackup(filename, confirmation, actor) {
  if (!databaseBackupName.test(filename || '')) throw new Error('資料庫備份檔名無效。');
  if (confirmation !== '還原資料庫') throw new Error('請輸入「還原資料庫」確認操作。');
  return hostOps('POST', '/backups/database/restore', { filename, confirmation: 'RESTORE', actor });
}

export async function createSystemBackup(passphrase, actor) {
  if (!isValidPassphrase(passphrase)) throw new Error('請設定至少 8 個字元的備份密碼。');
  const archive = await hostOps('POST', '/backups/system/archive', { actor });
  if (!rawSystemBackupName.test(archive.filename || '')) throw new Error('系統維護服務回傳的備份檔名無效。');
  const source = path.join(systemBackupDirectory, archive.filename);
  const filename = `cnhcar-system-${timestamp()}.enc`;
  const destination = backupPath(filename);
  try {
    await encryptArchive(source, destination, passphrase);
    const fileStat = await stat(destination);
    await hostOps('POST', '/audit', { action: 'system-backup', actor, filename });
    return { filename, size: fileStat.size, createdAt: new Date().toISOString() };
  } catch (error) {
    await hostOps('POST', '/audit', { action: 'system-backup', actor, filename, result: 'failed' }).catch(() => {});
    await unlink(destination).catch(() => {});
    throw error;
  } finally { await removeRawFile(archive.filename); }
}

export async function restoreSystemBackup(filename, passphrase, confirmation, actor) {
  if (!systemBackupName.test(filename || '')) throw new Error('系統備份檔名無效。');
  if (confirmation !== '還原系統') throw new Error('請輸入「還原系統」確認操作。');
  if (!isValidPassphrase(passphrase)) throw new Error('請輸入建立備份時設定的密碼。');
  const selectedBackup = backupPath(filename);
  const safetyArchive = await hostOps('POST', '/backups/system/archive', { actor });
  if (!rawSystemBackupName.test(safetyArchive.filename || '')) throw new Error('無法建立還原前的安全備份。');
  const safetyRawPath = path.join(systemBackupDirectory, safetyArchive.filename);
  const safetyFilename = `cnhcar-system-${timestamp()}.enc`;
  const safetyPath = backupPath(safetyFilename);
  const restoreFilename = `.system-${randomBytes(12).toString('hex')}.tar.gz`;
  const restorePath = path.join(systemBackupDirectory, restoreFilename);
  let safetySaved = false;
  let accepted = false;
  try {
    await encryptArchive(safetyRawPath, safetyPath, passphrase);
    safetySaved = true;
    await decryptArchive(selectedBackup, restorePath, passphrase);
    const result = await hostOps('POST', '/backups/system/restore', {
      filename: restoreFilename,
      rollbackFilename: safetyArchive.filename,
      actor,
    });
    accepted = true;
    return { ...result, safetyBackup: safetyFilename };
  } finally {
    if (!accepted) {
      await removeRawFile(safetyArchive.filename);
      await removeRawFile(restoreFilename);
    }
    if (!safetySaved) await unlink(safetyPath).catch(() => {});
  }
}

export async function deleteAdminBackup(filename, actor) {
  if (!validBackupName(filename)) throw new Error('備份檔名無效。');
  return hostOps('POST', '/backups/delete', { filename, actor });
}

export async function getAdminBackupPath(filename) {
  const file = backupPath(filename);
  const fileStat = await lstat(file);
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) throw new Error('找不到備份檔。');
  return file;
}
