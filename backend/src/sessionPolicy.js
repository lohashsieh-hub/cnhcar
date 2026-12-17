export const SESSION_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
export const SESSION_MAX_DURATION_MS = 12 * 60 * 60 * 1000;
export const SESSION_WARNING_MS = 5 * 60 * 1000;

export function initializeSessionTiming(session, now = Date.now()) {
  if (!Number.isFinite(session.loginAt)) session.loginAt = now;
  if (!Number.isFinite(session.lastActivityAt)) session.lastActivityAt = now;
}

export function getSessionDeadlines(session) {
  return {
    idleExpiresAt: session.lastActivityAt + SESSION_IDLE_TIMEOUT_MS,
    absoluteExpiresAt: session.loginAt + SESSION_MAX_DURATION_MS,
  };
}

export function isSessionExpired(session, now = Date.now()) {
  const deadlines = getSessionDeadlines(session);
  return now >= deadlines.idleExpiresAt || now >= deadlines.absoluteExpiresAt;
}

export function recordSessionActivity(session, now = Date.now()) {
  initializeSessionTiming(session, now);
  session.lastActivityAt = now;
  return getSessionDeadlines(session);
}

export function getSessionCookieMaxAge(session, now = Date.now()) {
  const deadlines = getSessionDeadlines(session);
  return Math.max(0, Math.min(deadlines.idleExpiresAt - now, deadlines.absoluteExpiresAt - now));
}
