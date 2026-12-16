import 'dotenv/config';
import { createInterface, emitKeypressEvents } from 'node:readline';
import { stdin, stdout } from 'node:process';
import bcrypt from 'bcryptjs';
import { initDb, query, closePool, pool } from '../src/db.js';

try {
  await initDb();
  if (process.argv[2] === 'reset-password') {
    await resetPassword();
  } else {
    const activeAdmins = await query(
      `SELECT COUNT(*)::int AS count
       FROM accounts a
       WHERE a.status = 'active' AND EXISTS (
         SELECT 1 FROM roles r WHERE r.code = 'admin' AND r.id IN (
           SELECT role_id FROM account_roles WHERE account_id = a.id
           UNION SELECT role_id FROM accounts legacy WHERE legacy.id = a.id AND legacy.role_id IS NOT NULL
         )
       )`,
    );

    if (activeAdmins.rows[0].count > 0) {
      const confirmation = await ask('已有啟用中的管理者帳號，仍要新增另一位嗎？輸入 yes 確認：');
      if (confirmation !== 'yes') {
        console.log('已取消建立管理者。');
      } else {
        await createAdmin();
      }
    } else {
      await createAdmin();
    }
  }
} catch (error) {
  console.error(error.message || '建立管理者失敗。');
  process.exitCode = 1;
} finally {
  await closePool();
}

async function createAdmin() {
  const username = (await ask('管理者帳號：')).trim();
  const email = (await ask('電子郵件：')).trim().toLowerCase();
  const password = await askSecret('初始密碼（至少 8 個字元）：');
  const confirmation = await askSecret('再次輸入初始密碼：');

  if (!username || !email || password.length < 8 || password.length > 128 || password !== confirmation) {
    throw new Error('帳號、電子郵件或密碼不符合條件。');
  }

  const roleResult = await query("SELECT id FROM roles WHERE code = 'admin'");
  if (!roleResult.rows[0]) throw new Error('admin role is missing; database initialization failed');
  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();
  let result;
  try {
    await client.query('BEGIN');
    result = await client.query(
      `INSERT INTO accounts (username, email, password_hash, role_id, person_id, status)
       VALUES ($1, $2, $3, $4, NULL, 'active') RETURNING id, username`,
      [username, email, passwordHash, roleResult.rows[0].id],
    );
    await client.query('INSERT INTO account_roles (account_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [result.rows[0].id, roleResult.rows[0].id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  console.log(`已建立管理者帳號：${result.rows[0].username}`);
}

async function resetPassword() {
  const username = (await ask('要重設的帳號：')).trim();
  const password = await askSecret('新密碼（至少 8 個字元）：');
  const confirmation = await askSecret('再次輸入新密碼：');

  if (!username || password.length < 8 || password.length > 128 || password !== confirmation) {
    throw new Error('帳號或密碼不符合條件。');
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const result = await query(
    `UPDATE accounts
     SET password_hash = $1, updated_at = NOW()
     WHERE username = $2
     RETURNING username`,
    [passwordHash, username],
  );
  if (!result.rows[0]) throw new Error('找不到指定帳號。');
  console.log(`已重設帳號密碼：${result.rows[0].username}`);
}

function ask(message) {
  const prompt = createInterface({ input: stdin, output: stdout });
  return new Promise((resolve) => prompt.question(message, (answer) => {
    prompt.close();
    resolve(answer);
  }));
}

function askSecret(message) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    throw new Error('請在互動式終端機執行，以隱藏方式輸入管理者密碼。');
  }

  stdout.write(message);
  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.resume();

  return new Promise((resolve, reject) => {
    let value = '';
    const finish = () => {
      stdin.off('keypress', onKeypress);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
    };
    const onKeypress = (character, key = {}) => {
      if (key.ctrl && key.name === 'c') {
        finish();
        reject(new Error('已取消建立管理者。'));
        return;
      }
      if (key.name === 'return' || key.name === 'enter') {
        finish();
        resolve(value);
        return;
      }
      if (key.name === 'backspace') {
        value = value.slice(0, -1);
        return;
      }
      if (character && !key.ctrl && !key.meta) value += character;
    };
    stdin.on('keypress', onKeypress);
  });
}
