const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const express = require('express');
const bcrypt = require('bcryptjs');
const pg = require('pg');

const { Pool } = pg;
const execFileAsync = promisify(execFile);
const app = express();
const stateDir = process.env.MANAGER_STATE_DIR || '/var/lib/cnhcar-manager';
const appRepoDir = process.env.APP_REPO_DIR || '/opt/cnhcar/releases';
const appEnvFile = process.env.APP_ENV_FILE || path.join(stateDir, 'app.env');
const controlRepoDir = process.env.CONTROL_REPO_DIR || '/opt/cnhcar/control';
const backupDir = process.env.BACKUP_DIR || '/var/backups/cnhcar';
const manageScript = path.join(controlRepoDir, 'deploy', 'manage.sh');
const managerUpdaterScript = path.join('/manager', 'update-manager.sh');
const managerImage = process.env.MANAGER_IMAGE || 'cnhcar-manager:local';
const managerUpdateStatusFile = path.join(stateDir, 'manager-update.json');
const managerUpdateLogFile = path.join(stateDir, 'manager-update.log');
const managerSecret = process.env.SESSION_SECRET;
const expectedRepository = /^git@github\.com:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/;
const validTag = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const jobs = new Map();
let operationRunning = false;
let appPool;
let appPoolUrl = '';
const tokenAttempts = new Map();
const loginAttempts = new Map();

if (!managerSecret || managerSecret.length < 32) throw new Error('SESSION_SECRET must contain at least 32 characters.');
fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });

function statePath() { return path.join(stateDir, 'control-state.json'); }
function readState() {
  try { return JSON.parse(fs.readFileSync(statePath(), 'utf8')); }
  catch { return { setupComplete: false, repositoryUrl: process.env.REPOSITORY_URL || '' }; }
}
function saveState(next) {
  const temp = `${statePath()}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, statePath());
}
function saveManagerUpdateStatus(job) {
  const temp = `${managerUpdateStatusFile}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(job)}\n`, { mode: 0o600 });
  fs.renameSync(temp, managerUpdateStatusFile);
}
function readManagerUpdateStatus(jobId) {
  try {
    const job = JSON.parse(fs.readFileSync(managerUpdateStatusFile, 'utf8'));
    if (jobId && job.id !== jobId) return null;
    const output = fs.existsSync(managerUpdateLogFile) ? fs.readFileSync(managerUpdateLogFile, 'utf8').slice(-120_000) : '';
    return { ...job, output, error: job.status === 'failed' ? job.message : '' };
  } catch { return null; }
}
function managerUpdateIsRunning() {
  const job = readManagerUpdateStatus();
  return job?.status === 'running' && Date.now() - Date.parse(job.updatedAt) < 45 * 60 * 1000;
}
function readAppConfig() {
  if (!fs.existsSync(appEnvFile)) return {};
  const values = {};
  for (const line of fs.readFileSync(appEnvFile, 'utf8').split(/\r?\n/)) {
    const index = line.indexOf('=');
    if (index > 0) values[line.slice(0, index)] = line.slice(index + 1);
  }
  return values;
}
function writeAppConfig(updates) {
  const config = readAppConfig();
  Object.assign(config, updates);
  const temp = `${appEnvFile}.tmp`;
  fs.writeFileSync(temp, `${Object.entries(config).map(([key, value]) => `${key}=${value}`).join('\n')}\n`, { mode: 0o600 });
  fs.renameSync(temp, appEnvFile);
}
function normalizeAppOrigins(primaryUrl, additionalOrigins, appPort) {
  if (typeof primaryUrl !== 'string' || !primaryUrl.trim()) throw new Error('請輸入主要系統網址。');
  const values = [primaryUrl, ...(Array.isArray(additionalOrigins) ? additionalOrigins : String(additionalOrigins || '').split(','))];
  const origins = [];
  for (const value of values) {
    const text = String(value || '').trim();
    if (!text) continue;
    let url;
    try { url = new URL(text); } catch { throw new Error(`網址格式錯誤：${text}`); }
    if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || Number(url.port || 80) !== appPort || !/^[A-Za-z0-9.-]+$/.test(url.hostname)) {
      throw new Error(`允許的網址需使用 http、主機名稱需有效，且連接埠須為 ${appPort}：${text}`);
    }
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  if (!origins.length || origins[0] !== new URL(primaryUrl.trim()).origin) throw new Error('請輸入主要系統網址。');
  return origins;
}
function databasePool() {
  const config = readAppConfig();
  if (!config.DATABASE_URL) throw new Error('The application database is not configured.');
  if (!appPool || appPoolUrl !== config.DATABASE_URL) {
    if (appPool) appPool.end().catch(() => {});
    appPool = new Pool({ connectionString: config.DATABASE_URL, max: 3, connectionTimeoutMillis: 2500 });
    appPoolUrl = config.DATABASE_URL;
  }
  return appPool;
}
function hash(value) { return crypto.createHash('sha256').update(value).digest(); }
function activationMatches(code) {
  if (typeof code !== 'string' || code.length < 32) return false;
  const expected = readState().activationHash || process.env.BOOTSTRAP_TOKEN_HASH || '';
  if (!expected) return false;
  const actual = hash(code);
  const stored = Buffer.from(expected, 'hex');
  return stored.length === actual.length && crypto.timingSafeEqual(stored, actual);
}
function signedSession(userId, expiresAt, authVersion) {
  const payload = Buffer.from(JSON.stringify({ userId, expiresAt, authVersion })).toString('base64url');
  const signature = crypto.createHmac('sha256', managerSecret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function signedJobSession(jobId, expiresAt) {
  const payload = Buffer.from(JSON.stringify({ jobId, expiresAt })).toString('base64url');
  const signature = crypto.createHmac('sha256', managerSecret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function verifyJobSession(token, jobId) {
  if (!token || typeof token !== 'string') return false;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return false;
  const expected = crypto.createHmac('sha256', managerSecret).update(payload).digest();
  const received = Buffer.from(signature, 'base64url');
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.jobId === jobId && data.expiresAt > Date.now();
  } catch { return false; }
}
function verifySession(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = crypto.createHmac('sha256', managerSecret).update(payload).digest();
  let received;
  try { received = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!Number.isInteger(data.userId) || data.expiresAt < Date.now()) return null;
    return data;
  } catch { return null; }
}
function readCookie(req, name) {
  const entry = (req.headers.cookie || '').split(';').map((value) => value.trim()).find((value) => value.startsWith(`${name}=`));
  return entry ? decodeURIComponent(entry.slice(name.length + 1)) : '';
}
function allowedOrigin(req, res, next) {
  const origin = req.get('origin');
  const expected = process.env.MANAGER_PUBLIC_URL;
  if (origin && origin !== expected) return res.status(403).json({ error: '來源網址不允許。' });
  next();
}
function rateLimit(map, req, res, next) {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const current = map.get(key) || { count: 0, resetAt: now + 60_000 };
  if (current.resetAt < now) { current.count = 0; current.resetAt = now + 60_000; }
  current.count += 1;
  map.set(key, current);
  if (current.count > 10) return res.status(429).json({ error: '嘗試次數過多，請稍後再試。' });
  next();
}
function requireActivation(req, res) {
  if (!activationMatches(req.body?.activationCode || req.query?.activationCode)) {
    res.status(401).json({ error: '啟用碼錯誤或已失效。' });
    return false;
  }
  return true;
}
async function findAdminById(userId) {
  const result = await databasePool().query(
    `SELECT a.id, a.username, a.email, a.password_hash
     FROM accounts a
     WHERE a.id = $1 AND a.status = 'active'
       AND EXISTS (
         SELECT 1 FROM roles r WHERE r.code = 'admin' AND (
           r.id = a.role_id OR EXISTS (
             SELECT 1 FROM account_roles ar WHERE ar.account_id = a.id AND ar.role_id = r.id
           )
         )
       )`,
    [userId],
  );
  if (!result.rows[0]) return null;
  const { password_hash: passwordHash, ...user } = result.rows[0];
  user.authVersion = crypto.createHmac('sha256', managerSecret).update(passwordHash).digest('hex');
  return user;
}
async function requireAdmin(req, res, next) {
  try {
    const data = verifySession(readCookie(req, 'cnhcar_manager'));
    if (!data) return res.status(401).json({ error: '請先登入管理中心。' });
    const user = await findAdminById(data.userId);
    if (!user || user.authVersion !== data.authVersion) return res.status(403).json({ error: '此帳號目前沒有啟用中的系統管理員權限。' });
    const { authVersion, ...publicUser } = user;
    req.user = publicUser;
    next();
  } catch (error) {
    res.status(503).json({ error: `無法驗證系統管理員：${error.message}` });
  }
}
function runCapture(file, args, options = {}) {
  return execFileAsync(file, args, { cwd: controlRepoDir, env: childEnv(), maxBuffer: 5 * 1024 * 1024, ...options });
}
function childEnv(extra = {}) {
  const keyName = process.env.SSH_KEY_NAME || 'id_ed25519';
  return {
    ...process.env,
    APP_REPO_DIR: appRepoDir,
    APP_ENV_FILE: appEnvFile,
    BACKUP_DIR: backupDir,
    GIT_SSH_COMMAND: `ssh -i /root/.ssh/${keyName} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${stateDir}/known_hosts`,
    ...extra,
  };
}
function addOutput(job, chunk) {
  job.output = `${job.output}${chunk}`.slice(-250_000);
  job.updatedAt = new Date().toISOString();
}
function startJob(label, runner) {
  if (operationRunning || managerUpdateIsRunning()) throw new Error('另一項作業正在執行，請稍後再試。');
  operationRunning = true;
  const id = crypto.randomUUID();
  const job = { id, label, status: 'running', output: '', error: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  jobs.set(id, job);
  Promise.resolve().then(() => runner(job)).then(() => {
    job.status = 'succeeded';
  }).catch((error) => {
    job.status = 'failed';
    job.error = error.message || '作業失敗。';
    addOutput(job, `\n${job.error}\n`);
  }).finally(() => {
    job.updatedAt = new Date().toISOString();
    operationRunning = false;
  });
  return job;
}
function runManagerScript(job, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [manageScript, ...args], { cwd: controlRepoDir, env: childEnv() });
    child.stdout.on('data', (data) => addOutput(job, data.toString()));
    child.stderr.on('data', (data) => addOutput(job, data.toString()));
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(`部署命令結束，代碼 ${code}。`)));
  });
}
async function listTags(repositoryUrl = readState().repositoryUrl || process.env.REPOSITORY_URL) {
  if (!expectedRepository.test(repositoryUrl || '')) throw new Error('GitHub SSH 位址格式錯誤。');
  if (!fs.existsSync(path.join(appRepoDir, '.git'))) {
    await runCapture('git', ['clone', '--no-checkout', repositoryUrl, appRepoDir], { env: childEnv() });
    await runCapture('git', ['-C', appRepoDir, 'config', 'core.sshCommand', childEnv().GIT_SSH_COMMAND]);
  } else {
    await runCapture('git', ['-C', appRepoDir, 'remote', 'set-url', 'origin', repositoryUrl]);
    await runCapture('git', ['-C', appRepoDir, 'fetch', '--tags', '--prune', 'origin']);
  }
  const { stdout } = await runCapture('git', ['-C', appRepoDir, 'tag', '--sort=-version:refname']);
  return stdout.split(/\r?\n/).filter((tag) => validTag.test(tag)).slice(0, 100);
}
function appConfigLines({ appPort, appOrigins, dbPassword, sessionSecret }) {
  const databaseUrl = `postgresql://postgres:${dbPassword}@db:5432/cnhcar`;
  const bindAddress = process.env.MANAGER_BIND_ADDRESS || '0.0.0.0';
  return [
    `APP_BIND_ADDRESS=${bindAddress}`,
    `APP_PORT=${appPort}`,
    `APP_ORIGINS=${appOrigins.join(',')}`,
    `DB_PASSWORD=${dbPassword}`,
    `DATABASE_URL=${databaseUrl}`,
    `SESSION_SECRET=${sessionSecret}`,
  ].join('\n') + '\n';
}
async function createInitialAdmin({ username, email, password }) {
  const pool = databasePool();
  const existing = await pool.query('SELECT id, username, email, password_hash FROM accounts WHERE username = $1 AND status = \'active\'', [username]);
  if (existing.rows[0]) {
    const account = existing.rows[0];
    const admin = await findAdminById(account.id);
    if (admin && account.email.toLowerCase() === email.toLowerCase() && await bcrypt.compare(password, account.password_hash)) return account;
    throw new Error('此帳號已存在；請輸入既有管理員資料，或更換帳號名稱。');
  }
  const activeAdmin = await pool.query(
    `SELECT a.id FROM accounts a WHERE a.status = 'active' AND EXISTS (
       SELECT 1 FROM roles r WHERE r.code = 'admin' AND (
         r.id = a.role_id OR EXISTS (SELECT 1 FROM account_roles ar WHERE ar.account_id = a.id AND ar.role_id = r.id)
       )
     ) LIMIT 1`,
  );
  if (activeAdmin.rows[0]) throw new Error('系統已存在管理員；請以該帳號登入管理中心。');
  const role = await pool.query("SELECT id FROM roles WHERE code = 'admin'");
  if (!role.rows[0]) throw new Error('資料庫尚未建立系統管理員角色。');
  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `INSERT INTO accounts (username, email, password_hash, role_id, person_id, status)
       VALUES ($1, $2, $3, $4, NULL, 'active') RETURNING id, username`,
      [username, email, passwordHash, role.rows[0].id],
    );
    await client.query('INSERT INTO account_roles (account_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [result.rows[0].id, role.rows[0].id]);
    await client.query('COMMIT');
    return result.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
app.get('/api/state', (req, res) => {
  const state = readState();
  const managerUrl = process.env.MANAGER_PUBLIC_URL || '';
  let suggestedAppUrl = '';
  try { const url = new URL(managerUrl); suggestedAppUrl = `${url.protocol}//${url.hostname}`; } catch { /* Bootstrap will show an empty value. */ }
  res.json({ setupComplete: Boolean(state.setupComplete), repositoryUrl: state.repositoryUrl || process.env.REPOSITORY_URL || '', appUrl: state.appUrl || '', appPort: state.appPort || 80, appOrigins: state.appOrigins || (state.appUrl ? [state.appUrl] : []), managerUrl, suggestedAppUrl });
});
app.post('/api/setup/tags', allowedOrigin, rateLimit.bind(null, tokenAttempts), async (req, res) => {
  if (!requireActivation(req, res)) return;
  try { res.json({ tags: await listTags(req.body.repositoryUrl || readState().repositoryUrl) }); }
  catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/setup', allowedOrigin, rateLimit.bind(null, tokenAttempts), async (req, res) => {
  if (readState().setupComplete) return res.status(409).json({ error: '系統已完成設定，請使用系統管理員登入。' });
  if (!requireActivation(req, res)) return;
  const { repositoryUrl, appPort, appUrl, additionalOrigins = '', tag, username, email, password } = req.body || {};
  const port = Number(appPort);
  if (!expectedRepository.test(repositoryUrl || '') || !validTag.test(tag || '')) return res.status(400).json({ error: 'GitHub repository 或版本標籤格式錯誤。' });
  if (!Number.isInteger(port) || (port !== 80 && port < 1024) || port > 65535) return res.status(400).json({ error: '主系統連接埠需為 80 或介於 1024 至 65535。' });
  let parsedUrl;
  try { parsedUrl = new URL(appUrl); } catch { return res.status(400).json({ error: '請輸入有效的主系統網址。' }); }
  let appOrigins;
  try { appOrigins = normalizeAppOrigins(appUrl, additionalOrigins, port); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  if (!/^[A-Za-z0-9_.-]{1,60}$/.test(username || '') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '') || typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: '管理員帳號、電子郵件或密碼不符合規則。' });
  }
  if (operationRunning) return res.status(409).json({ error: '另一項作業正在執行。' });
  try {
    const tags = await listTags(repositoryUrl);
    if (!tags.includes(tag)) return res.status(400).json({ error: `GitHub 找不到版本標籤 ${tag}。` });
    const state = readState();
    state.repositoryUrl = repositoryUrl;
    state.appUrl = parsedUrl.origin;
    state.appPort = port;
    state.appOrigins = appOrigins;
    state.releaseTag = tag;
    saveState(state);
    const dbPassword = crypto.randomBytes(32).toString('hex');
    const sessionSecret = crypto.randomBytes(48).toString('hex');
    if (fs.existsSync(appEnvFile)) {
      const saved = readAppConfig();
      if (Number(saved.APP_PORT) !== port || saved.APP_ORIGINS !== appOrigins.join(',')) return res.status(409).json({ error: '安裝已開始；請使用原先的網址、連接埠和允許來源繼續。' });
    } else {
      fs.writeFileSync(appEnvFile, appConfigLines({ appPort: port, appOrigins, dbPassword, sessionSecret }), { mode: 0o600 });
    }
    const job = startJob('首次安裝', async (currentJob) => {
      currentJob.output += `準備部署 ${tag}\n`;
      await runManagerScript(currentJob, ['install', tag]);
      await createInitialAdmin({ username, email: email.toLowerCase(), password });
      const next = readState();
      next.setupComplete = true;
      next.appUrl = parsedUrl.origin;
      next.appPort = port;
      next.appOrigins = appOrigins;
      next.repositoryUrl = repositoryUrl;
      next.releaseTag = tag;
      delete next.activationHash;
      saveState(next);
      try { fs.unlinkSync(path.join(stateDir, 'activation.sha256')); } catch { /* The one-time token is invalidated in state. */ }
      currentJob.output += `已建立系統管理員 ${username}\n`;
    });
    const setupExpires = Date.now() + 60 * 60 * 1000;
    res.cookie('cnhcar_setup', signedJobSession(job.id, setupExpires), { httpOnly: true, sameSite: 'strict', secure: false, maxAge: 60 * 60 * 1000, path: '/' });
    res.status(202).json({ jobId: job.id });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.get('/api/jobs/:id', async (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: '找不到作業。' });
  const state = readState();
  const activationCode = req.query.activationCode;
  const hasSetupSession = verifyJobSession(readCookie(req, 'cnhcar_setup'), job.id);
  if (state.setupComplete && !hasSetupSession) {
    const token = verifySession(readCookie(req, 'cnhcar_manager'));
    if (!token) return res.status(401).json({ error: '請先登入管理中心。' });
    const user = await findAdminById(token.userId);
    if (!user || user.authVersion !== token.authVersion) return res.status(403).json({ error: '此帳號沒有系統管理員權限。' });
  } else if (!state.setupComplete && !hasSetupSession && !activationMatches(activationCode)) {
    return res.status(401).json({ error: '啟用碼錯誤或已失效。' });
  }
  res.json({ job: { ...job } });
});
app.post('/api/login', allowedOrigin, rateLimit.bind(null, loginAttempts), async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string') return res.status(400).json({ error: '請輸入帳號與密碼。' });
  try {
    const result = await databasePool().query(
      `SELECT a.id, a.username, a.password_hash
       FROM accounts a
       WHERE a.username = $1 AND a.status = 'active'
         AND EXISTS (SELECT 1 FROM roles r WHERE r.code = 'admin' AND (
           r.id = a.role_id OR EXISTS (SELECT 1 FROM account_roles ar WHERE ar.account_id = a.id AND ar.role_id = r.id)
         ))`,
      [username],
    );
    const account = result.rows[0];
    if (!account || !(await bcrypt.compare(password, account.password_hash))) return res.status(401).json({ error: '帳號或密碼錯誤，或帳號沒有系統管理員權限。' });
    const expiresAt = Date.now() + 8 * 60 * 60 * 1000;
    const authVersion = crypto.createHmac('sha256', managerSecret).update(account.password_hash).digest('hex');
    res.clearCookie('cnhcar_setup', { httpOnly: true, sameSite: 'strict', secure: false, path: '/' });
    res.cookie('cnhcar_manager', signedSession(account.id, expiresAt, authVersion), { httpOnly: true, sameSite: 'strict', secure: false, maxAge: 8 * 60 * 60 * 1000, path: '/' });
    res.json({ user: { id: account.id, username: account.username } });
  } catch (error) { res.status(503).json({ error: `登入服務目前無法使用：${error.message}` }); }
});
app.post('/api/logout', allowedOrigin, (_req, res) => {
  res.clearCookie('cnhcar_manager', { httpOnly: true, sameSite: 'strict', secure: false, path: '/' });
  res.json({ ok: true });
});
app.get('/api/me', requireAdmin, (req, res) => {
  const state = readState();
  res.json({ user: req.user, repositoryUrl: state.repositoryUrl, releaseTag: state.releaseTag, appUrl: state.appUrl, appPort: state.appPort || 80, appOrigins: state.appOrigins || (state.appUrl ? [state.appUrl] : []) });
});
app.get('/api/tags', requireAdmin, async (_req, res) => {
  try { res.json({ tags: await listTags() }); } catch (error) { res.status(400).json({ error: error.message }); }
});
app.get('/api/releases/source', requireAdmin, async (_req, res) => {
  try {
    await runCapture('git', ['-C', appRepoDir, 'fetch', '--prune', 'origin', 'main', '--tags']);
    const [{ stdout: commit }, { stdout: subject }] = await Promise.all([
      runCapture('git', ['-C', appRepoDir, 'rev-parse', 'origin/main']),
      runCapture('git', ['-C', appRepoDir, 'log', '-1', '--format=%s', 'origin/main']),
    ]);
    res.json({ branch: 'main', commit: commit.trim(), subject: subject.trim(), repositoryUrl: readState().repositoryUrl || process.env.REPOSITORY_URL || '' });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/releases', requireAdmin, allowedOrigin, async (req, res) => {
  const requestedVersion = String(req.body?.version || '').trim();
  const version = requestedVersion.replace(/^V/, 'v');
  if (!/^v\d+\.\d+\.\d+$/.test(version)) return res.status(400).json({ error: 'Version must use the format vX.Y.Z, for example v1.0.7.' });
  try {
    const job = startJob(`Publish ${version}`, async (currentJob) => {
      await runCapture('git', ['-C', appRepoDir, 'fetch', '--prune', 'origin', 'main', '--tags']);
      const { stdout: commitOutput } = await runCapture('git', ['-C', appRepoDir, 'rev-parse', 'origin/main']);
      const commit = commitOutput.trim();
      let tagExists = false;
      try {
        await runCapture('git', ['-C', appRepoDir, 'show-ref', '--verify', '--quiet', `refs/tags/${version}`]);
        tagExists = true;
      } catch (error) {
        if (error.code !== 1) throw error;
      }
      if (tagExists) throw new Error(`Version ${version} already exists and cannot be changed.`);
      addOutput(currentJob, `Tagging origin/main ${commit.slice(0, 12)}\n`);
      await runCapture('git', ['-C', appRepoDir, 'tag', '-a', version, commit, '-m', `Release ${version}`]);
      try {
        await runCapture('git', ['-C', appRepoDir, 'push', 'origin', `refs/tags/${version}`]);
      } catch (error) {
        await runCapture('git', ['-C', appRepoDir, 'tag', '-d', version]).catch(() => {});
        throw error;
      }
      addOutput(currentJob, `Published ${version} from ${commit}\n`);
    });
    res.status(202).json({ jobId: job.id, version });
  } catch (error) { res.status(409).json({ error: error.message }); }
});
app.get('/api/status', requireAdmin, async (_req, res) => {
  try {
    const { stdout } = await runCapture('docker', ['compose', '--project-name', 'cnhcar', '--env-file', appEnvFile, '-f', path.join(appRepoDir, 'deploy/compose.yml'), 'ps', '--all', '--format', 'json']);
    const services = stdout.split(/\r?\n/).filter(Boolean).map((line) => { try { const row = JSON.parse(line); return { name: row.Service || row.Name, state: row.State || 'unknown', status: row.Status || '' }; } catch { return null; } }).filter(Boolean);
    let healthy = false;
    try { const response = await fetch('http://api:4000/api/health', { signal: AbortSignal.timeout(2500) }); healthy = response.ok; } catch { /* The UI shows an unhealthy state. */ }
    const state = readState();
    res.json({ services, healthy, releaseTag: state.releaseTag || '', appUrl: state.appUrl || '' });
  } catch (error) { res.status(503).json({ error: error.message }); }
});
app.get('/api/logs', requireAdmin, async (req, res) => {
  const service = req.query.service;
  if (!['db', 'migrate', 'api', 'web'].includes(service)) return res.status(400).json({ error: '服務名稱錯誤。' });
  try {
    const { stdout, stderr } = await runCapture('docker', ['compose', '--project-name', 'cnhcar', '--env-file', appEnvFile, '-f', path.join(appRepoDir, 'deploy/compose.yml'), 'logs', '--no-color', '--tail=120', service]);
    res.json({ logs: `${stdout}${stderr}`.slice(-120_000) });
  } catch (error) { res.status(503).json({ error: error.message }); }
});
app.post('/api/deploy', requireAdmin, allowedOrigin, (req, res) => {
  const tag = req.body?.tag;
  if (!validTag.test(tag || '')) return res.status(400).json({ error: '版本標籤格式錯誤。' });
  try {
    const job = startJob(`更新至 ${tag}`, async (currentJob) => {
      await runManagerScript(currentJob, ['update', tag]);
      const state = readState(); state.releaseTag = tag; saveState(state);
    });
    res.status(202).json({ jobId: job.id });
  } catch (error) { res.status(409).json({ error: error.message }); }
});
app.post('/api/manager/update', requireAdmin, allowedOrigin, async (_req, res) => {
  if (operationRunning || managerUpdateIsRunning()) return res.status(409).json({ error: '另一項作業正在執行，請稍後再試。' });
  if (!fs.existsSync(managerUpdaterScript)) return res.status(503).json({ error: '目前管理中心版本不支援網頁更新，請先更新管理中心程式。' });
  const jobId = crypto.randomUUID();
  const job = { id: jobId, status: 'running', message: '正在啟動管理中心更新作業。', updatedAt: new Date().toISOString() };
  saveManagerUpdateStatus(job);
  fs.writeFileSync(managerUpdateLogFile, '正在啟動獨立更新作業。\n', { mode: 0o600 });
  const updaterName = `cnhcar-manager-updater-${jobId.slice(0, 8)}`;
  const args = [
    'run', '--detach', '--rm', '--name', updaterName,
    '--volume', '/var/run/docker.sock:/var/run/docker.sock',
    '--volume', `${controlRepoDir}:${controlRepoDir}`,
    '--volume', `${stateDir}:${stateDir}`,
    '--volume', '/root/.ssh:/root/.ssh:ro',
    '--env', `CONTROL_REPO_DIR=${controlRepoDir}`,
    '--env', `MANAGER_STATE_DIR=${stateDir}`,
    '--env', `MANAGER_ENV_FILE=${path.join(stateDir, 'manager.env')}`,
    '--env', `MANAGER_COMPOSE_FILE=${path.join(controlRepoDir, 'deploy', 'manager-compose.yml')}`,
    '--env', `SSH_KEY_NAME=${process.env.SSH_KEY_NAME || 'id_ed25519'}`,
    managerImage, '/bin/bash', managerUpdaterScript, jobId,
  ];
  try {
    await runCapture('docker', args);
    res.status(202).json({ jobId });
  } catch (error) {
    const failed = { ...job, status: 'failed', message: error.message || '無法啟動管理中心更新作業。', updatedAt: new Date().toISOString() };
    saveManagerUpdateStatus(failed);
    fs.appendFileSync(managerUpdateLogFile, `${failed.message}\n`);
    res.status(503).json({ error: failed.message });
  }
});
app.get('/api/manager-update/:id', requireAdmin, (req, res) => {
  const job = readManagerUpdateStatus(req.params.id);
  if (!job) return res.status(404).json({ error: '找不到管理中心更新作業。' });
  res.json({ job });
});
app.post('/api/services/:action', requireAdmin, allowedOrigin, (req, res) => {
  const action = req.params.action;
  if (!['start', 'stop', 'restart'].includes(action)) return res.status(404).json({ error: '服務操作不存在。' });
  try {
    const job = startJob(`${action} services`, (currentJob) => runManagerScript(currentJob, [action]));
    res.status(202).json({ jobId: job.id });
  } catch (error) { res.status(409).json({ error: error.message }); }
});
app.get('/api/backups', requireAdmin, (_req, res) => {
  const backups = fs.readdirSync(backupDir).filter((filename) => /^cnhcar-[0-9TZ]+\.dump$/.test(filename)).map((filename) => {
    const stats = fs.statSync(path.join(backupDir, filename));
    return { filename, size: stats.size, sizeLabel: `${(stats.size / 1024 / 1024).toFixed(2)} MB`, createdAt: new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'medium', timeStyle: 'short' }).format(stats.mtime) };
  }).sort((a, b) => b.filename.localeCompare(a.filename));
  res.json({ backups });
});
app.post('/api/backups', requireAdmin, allowedOrigin, (req, res) => {
  try { const job = startJob('建立資料庫備份', (currentJob) => runManagerScript(currentJob, ['backup'])); res.status(202).json({ jobId: job.id }); }
  catch (error) { res.status(409).json({ error: error.message }); }
});
app.get('/api/backups/:filename/download', requireAdmin, (req, res) => {
  const filename = req.params.filename;
  if (!/^cnhcar-[0-9TZ]+\.dump$/.test(filename)) return res.status(400).json({ error: '備份檔名稱錯誤。' });
  const file = path.join(backupDir, filename);
  if (!fs.existsSync(file)) return res.status(404).json({ error: '找不到備份檔。' });
  res.download(file, filename);
});
app.post('/api/restore', requireAdmin, allowedOrigin, (req, res) => {
  const filename = req.body?.filename;
  if (req.body?.confirmation !== 'RESTORE') return res.status(400).json({ error: '請完成復原確認。' });
  if (!/^cnhcar-[0-9TZ]+\.dump$/.test(filename || '') || !fs.existsSync(path.join(backupDir, filename))) return res.status(404).json({ error: '找不到備份檔。' });
  try { const job = startJob(`復原 ${filename}`, (currentJob) => runManagerScript(currentJob, ['restore', filename])); res.status(202).json({ jobId: job.id }); }
  catch (error) { res.status(409).json({ error: error.message }); }
});
app.put('/api/settings/repository', requireAdmin, allowedOrigin, async (req, res) => {
  const repositoryUrl = req.body?.repositoryUrl;
  if (!expectedRepository.test(repositoryUrl || '')) return res.status(400).json({ error: '請輸入有效的 GitHub SSH repository 位址。' });
  try {
    if (fs.existsSync(path.join(appRepoDir, '.git'))) await runCapture('git', ['-C', appRepoDir, 'remote', 'set-url', 'origin', repositoryUrl]);
    const state = readState(); state.repositoryUrl = repositoryUrl; saveState(state);
    res.json({ ok: true });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.put('/api/settings/network', requireAdmin, allowedOrigin, (req, res) => {
  const appPort = Number(req.body?.appPort);
  if (!Number.isInteger(appPort) || (appPort !== 80 && appPort < 1024) || appPort > 65535) {
    return res.status(400).json({ error: '主系統連接埠需為 80 或介於 1024 至 65535。' });
  }
  const primaryUrl = req.body?.appUrl;
  let appOrigins;
  try { appOrigins = normalizeAppOrigins(primaryUrl, req.body?.additionalOrigins, appPort); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  const oldConfig = readAppConfig();
  if (!oldConfig.APP_PORT || !oldConfig.APP_ORIGINS || !fs.existsSync(path.join(appRepoDir, 'deploy', 'compose.yml'))) {
    return res.status(409).json({ error: '主系統尚未完成首次安裝。' });
  }
  try {
    const job = startJob('更新主系統網址與連接埠', async (currentJob) => {
      writeAppConfig({ APP_PORT: String(appPort), APP_ORIGINS: appOrigins.join(',') });
      try {
        await runManagerScript(currentJob, ['configure-network']);
      } catch (error) {
        writeAppConfig({ APP_PORT: oldConfig.APP_PORT, APP_ORIGINS: oldConfig.APP_ORIGINS });
        try { await runManagerScript(currentJob, ['configure-network']); }
        catch (rollbackError) { addOutput(currentJob, `\n無法自動回復原連線設定：${rollbackError.message}\n`); }
        throw error;
      }
      const state = readState();
      state.appUrl = appOrigins[0];
      state.appPort = appPort;
      state.appOrigins = appOrigins;
      saveState(state);
    });
    res.status(202).json({ jobId: job.id });
  } catch (error) { res.status(409).json({ error: error.message }); }
});
app.use('/api', (_req, res) => res.status(404).json({ error: '管理中心 API 不存在。' }));
app.use(express.static(path.join(__dirname, 'public'), { index: 'manager.html', etag: false, maxAge: 0 }));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'manager.html')));
app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: '管理中心發生錯誤，請查看服務記錄。' });
});

const port = Number(process.env.MANAGER_PORT || 3000);
app.listen(port, '0.0.0.0', () => console.log(`cnhcar manager listening on ${port}`));
