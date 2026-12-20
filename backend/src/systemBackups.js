import { lstat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const backupDirectory = process.env.CNHCAR_BACKUP_DIR || '/var/backups/cnhcar';
const hostOpsSocket = process.env.CNHCAR_HOST_OPS_SOCKET || '/run/cnhcar-ops/ops.sock';
const databaseBackupName = /^cnhcar-\d{8}T(?:\d{6}|\d{12})Z\.dump$/;
export const MAX_DATABASE_BACKUP_UPLOAD_BYTES = 10 * 1024 * 1024 * 1024;

function isValidDatabaseBackupName(filename) {
  return databaseBackupName.test(filename || '');
}

function backupPath(filename) {
  if (!isValidDatabaseBackupName(filename)) throw new Error('資料庫備份檔名無效。');
  return path.join(backupDirectory, filename);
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
          const error = new Error(body.message || `主機作業失敗（${response.statusCode}）。`);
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

function hostOpsUpload(source, size, actor) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };
    const request = http.request({
      socketPath: hostOpsSocket,
      path: '/backups/database/upload',
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': size,
        'X-CNHCAR-Actor': encodeURIComponent(actor || 'system-admin'),
      },
    }, (response) => {
      const chunks = [];
      let responseSize = 0;
      response.on('data', (chunk) => {
        responseSize += chunk.length;
        if (responseSize > 5 * 1024 * 1024) {
          response.destroy(new Error('主機操作回應過大。'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { finish(new Error('主機操作回應格式無效。')); return; }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const error = new Error(body.message || `主機作業失敗（${response.statusCode}）。`);
          error.statusCode = response.statusCode;
          finish(error);
          return;
        }
        finish(null, body);
      });
      response.on('error', (error) => finish(error));
    });
    request.on('error', (error) => finish(error));
    pipeline(source, request).catch((error) => {
      request.destroy(error);
      finish(error);
    });
  });
}

export function validateDatabaseBackupUploadSize(value) {
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error('上傳檔案大小無效或為空檔。');
  }
  if (size > MAX_DATABASE_BACKUP_UPLOAD_BYTES) {
    const error = new Error('資料庫備份檔不可大於 10 GB。');
    error.statusCode = 413;
    throw error;
  }
  return size;
}

export async function listAdminBackups() {
  const database = await hostOps('GET', '/backups/database');
  return { database: database.backups };
}

export function listAdminOperations() {
  return hostOps('GET', '/audit');
}

export async function createDatabaseBackup(actor) {
  return hostOps('POST', '/backups/database', { actor });
}

export async function uploadDatabaseBackup(source, contentLength, actor) {
  const size = validateDatabaseBackupUploadSize(contentLength);
  return hostOpsUpload(source, size, actor);
}

export async function restoreDatabaseBackup(filename, confirmation, actor) {
  if (!isValidDatabaseBackupName(filename)) throw new Error('資料庫備份檔名無效。');
  if (confirmation !== '還原資料庫') throw new Error('請輸入「還原資料庫」確認操作。');
  return hostOps('POST', '/backups/database/restore', { filename, confirmation: 'RESTORE', actor });
}

export async function deleteAdminBackup(filename, actor) {
  if (!isValidDatabaseBackupName(filename)) throw new Error('資料庫備份檔名無效。');
  return hostOps('POST', '/backups/delete', { filename, actor });
}

export async function getAdminBackupPath(filename) {
  const file = backupPath(filename);
  const fileStat = await lstat(file);
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) throw new Error('找不到備份檔。');
  return file;
}
