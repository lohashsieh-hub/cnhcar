import assert from 'node:assert/strict';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { query } from '../src/db.js';

const agents = new WeakMap();

export async function createTestAdminSession(app) {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const unitResult = await query(
    `INSERT INTO units (code, name, unit_type)
     VALUES ($1, $2, 'department') RETURNING id`,
    [`TEST-${suffix}`, '測試管理單位'],
  );
  const personResult = await query(
    `INSERT INTO persons (name, unit_id, email, status)
     VALUES ($1, $2, $3, 'active') RETURNING id`,
    [`測試管理員-${suffix}`, unitResult.rows[0].id, `test-admin-${suffix}@example.test`],
  );
  const roleResult = await query("SELECT id FROM roles WHERE code = 'admin'");
  const username = `test-admin-${suffix}`;
  const password = 'test-admin-password';
  const passwordHash = await bcrypt.hash(password, 4);
  await query(
    `INSERT INTO accounts (username, email, password_hash, role_id, person_id, status)
     VALUES ($1, $2, $3, $4, $5, 'active')`,
    [username, `test-admin-${suffix}@example.test`, passwordHash, roleResult.rows[0].id, personResult.rows[0].id],
  );

  const agent = request.agent(app);
  const loginResponse = await agent.post('/api/auth/login').send({ username, password });
  assert.equal(loginResponse.status, 200, 'test admin should be able to log in');
  agents.set(app, agent);
}

export function requestWithAdminSession(app) {
  const agent = agents.get(app);
  if (!agent) throw new Error('Create a test admin session before making authenticated requests.');
  return agent;
}

export async function logoutTestAdminSession(app) {
  const agent = agents.get(app);
  if (!agent) return;
  await agent.post('/api/auth/logout');
  agents.delete(app);
}

export async function grantTestDriverRole(personId) {
  const suffix = `${personId}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const roleResult = await query("SELECT id FROM roles WHERE code = 'driver'");
  const passwordHash = await bcrypt.hash('test-driver-password', 4);
  await query(
    `INSERT INTO accounts (username, email, password_hash, role_id, person_id, status)
     VALUES ($1, $2, $3, $4, $5, 'active')`,
    [`test-driver-${suffix}`, `test-driver-${suffix}@example.test`, passwordHash, roleResult.rows[0].id, personId],
  );
}
