import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { decryptArchive, encryptArchive, restoreDatabaseBackup } from '../src/systemBackups.js';

test('encrypted system backups round-trip and reject a wrong password', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cnhcar-backup-test-'));
  const source = path.join(directory, 'source.tar.gz');
  const encrypted = path.join(directory, 'backup.enc');
  const restored = path.join(directory, 'restored.tar.gz');
  try {
    const contents = Buffer.from('offline release and private configuration');
    await writeFile(source, contents);
    await assert.rejects(encryptArchive(source, encrypted, '1234567'), /至少 8 個字元/);
    await encryptArchive(source, encrypted, '12345678');
    await decryptArchive(encrypted, restored, '12345678');
    assert.deepEqual(await readFile(restored), contents);
    await assert.rejects(decryptArchive(encrypted, path.join(directory, 'wrong.tar.gz'), 'incorrect-password'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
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
