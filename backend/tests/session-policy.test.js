import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSessionCookieMaxAge,
  getSessionDeadlines,
  initializeSessionTiming,
  isSessionExpired,
  recordSessionActivity,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_MAX_DURATION_MS,
} from '../src/sessionPolicy.js';

test('session expiration uses the 15-minute idle limit and 12-hour maximum', () => {
  const loginAt = 1_000;
  const session = { loginAt, lastActivityAt: loginAt };

  assert.deepEqual(getSessionDeadlines(session), {
    idleExpiresAt: loginAt + SESSION_IDLE_TIMEOUT_MS,
    absoluteExpiresAt: loginAt + SESSION_MAX_DURATION_MS,
  });
  assert.equal(isSessionExpired(session, loginAt + SESSION_IDLE_TIMEOUT_MS - 1), false);
  assert.equal(isSessionExpired(session, loginAt + SESSION_IDLE_TIMEOUT_MS), true);
  session.lastActivityAt = loginAt + SESSION_MAX_DURATION_MS - 1;
  assert.equal(isSessionExpired(session, loginAt + SESSION_MAX_DURATION_MS), true);
});

test('activity extends the idle deadline without extending the maximum login time', () => {
  const loginAt = 10_000;
  const session = { loginAt, lastActivityAt: loginAt };
  const activityAt = loginAt + 5 * 60 * 1000;

  const deadlines = recordSessionActivity(session, activityAt);

  assert.equal(deadlines.idleExpiresAt, activityAt + SESSION_IDLE_TIMEOUT_MS);
  assert.equal(deadlines.absoluteExpiresAt, loginAt + SESSION_MAX_DURATION_MS);
});

test('legacy sessions without timestamps get timing values on first use', () => {
  const session = {};
  const now = 42_000;

  initializeSessionTiming(session, now);

  assert.deepEqual(session, { loginAt: now, lastActivityAt: now });
});

test('cookie lifetime stops at the absolute deadline even with recent activity', () => {
  const session = { loginAt: 0, lastActivityAt: SESSION_MAX_DURATION_MS - 30_000 };

  assert.equal(getSessionCookieMaxAge(session, SESSION_MAX_DURATION_MS - 30_000), 30_000);
});
