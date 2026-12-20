import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { unlink } from 'node:fs/promises';

const socketPath = process.platform === 'win32'
  ? `\\\\.\\pipe\\cnhcar-host-ops-test-${process.pid}-${randomUUID()}`
  : path.join(os.tmpdir(), `cnhcar-host-ops-test-${process.pid}-${randomUUID()}.sock`);
process.env.CNHCAR_HOST_OPS_SOCKET = socketPath;

const {
  MAX_DATABASE_BACKUP_UPLOAD_BYTES,
  restoreDatabaseBackup,
  uploadDatabaseBackup,
  validateDatabaseBackupUploadSize,
} = await import('../src/systemBackups.js');

test('database dump upload streams bytes and records the host-ops result', async () => {
  const contents = Buffer.from([0, 1, 2, 255, 13, 10]);
  let uploaded = Buffer.alloc(0);
  let uploadedHeaders;
  const server = createServer((request, response) => {
    uploadedHeaders = { url: request.url, ...request.headers };
    request.on('data', (chunk) => { uploaded = Buffer.concat([uploaded, chunk]); });
    request.on('end', () => {
      response.writeHead(201, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        filename: 'cnhcar-20261220T153452000000Z.dump',
        size: contents.length,
        sha256: createHash('sha256').update(contents).digest('hex'),
      }));
    });
  });
  server.listen(socketPath);
  await once(server, 'listening');
  try {
    const result = await uploadDatabaseBackup(
      Readable.from([contents.subarray(0, 3), contents.subarray(3)]),
      contents.length,
      'test-admin',
    );
    assert.deepEqual(uploaded, contents);
    assert.equal(uploadedHeaders.url, '/backups/database/upload');
    assert.equal(uploadedHeaders['content-type'], 'application/octet-stream');
    assert.equal(Number(uploadedHeaders['content-length']), contents.length);
    assert.equal(decodeURIComponent(uploadedHeaders['x-cnhcar-actor']), 'test-admin');
    assert.equal(result.filename, 'cnhcar-20261220T153452000000Z.dump');
    assert.equal(result.size, contents.length);
    assert.equal(result.sha256, createHash('sha256').update(contents).digest('hex'));
  } finally {
    server.close();
    await once(server, 'close');
    if (process.platform !== 'win32') await unlink(socketPath);
  }
});

test('database dump upload rejects invalid sizes and files over the limit', () => {
  assert.throws(() => validateDatabaseBackupUploadSize(undefined), /大小無效或為空檔/);
  assert.throws(() => validateDatabaseBackupUploadSize('0'), /大小無效或為空檔/);
  assert.throws(
    () => validateDatabaseBackupUploadSize(String(MAX_DATABASE_BACKUP_UPLOAD_BYTES + 1)),
    /不可大於 10 GB/,
  );
  assert.equal(validateDatabaseBackupUploadSize('1024'), 1024);
});

test('database restore rejects an invalid filename or missing confirmation before contacting the host', async () => {
  await assert.rejects(
    restoreDatabaseBackup('../outside.dump', '還原資料庫', 'test-admin'),
    /檔名無效/,
  );
  await assert.rejects(
    restoreDatabaseBackup('cnhcar-20261217T101010000000Z.dump', '不確認', 'test-admin'),
    /請輸入/,
  );
});
