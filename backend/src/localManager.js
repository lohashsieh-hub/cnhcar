import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile, spawn } from 'node:child_process';
import express from 'express';

const execFileAsync = promisify(execFile);
const app = express();
const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '../..');
const frontendRoot = path.resolve(projectRoot, 'frontend/dist-local-manager');
const appData = process.env.LOCALAPPDATA || path.join(os.homedir(), '.config');
const configDir = path.join(appData, 'CNHCAR-Manager');
const configFile = path.join(configDir, 'config.json');
const port = Number(process.env.LOCAL_MANAGER_PORT || 4178);
const forbiddenFile = /(^|\/)(\.env($|\.)|.*\.(pem|key|p12|pfx)$|id_(rsa|ed25519)|credentials(\.json)?$|secrets?($|\.))/i;
let busy = false;

fs.mkdirSync(configDir, { recursive: true });
function readConfig() {
  const defaults = { repoDir: projectRoot, ubuntuHost: '', ubuntuUser: '', ubuntuPort: 22, sshKeyPath: '', appUrl: '', appPort: 80, additionalOrigins: '' };
  try { return { ...defaults, ...JSON.parse(fs.readFileSync(configFile, 'utf8')) }; }
  catch { return defaults; }
}
function saveConfig(value) {
  const temp = `${configFile}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, configFile);
}
function safePath(value) {
  if (typeof value !== 'string' || !value || /[\0-\x1f]/.test(value) || path.isAbsolute(value)) throw new Error('檔案路徑格式無效。');
  const normalized = value.replaceAll('\\', '/');
  if (normalized.split('/').some((part) => part === '..' || part === '.')) throw new Error('不允許使用相對跳脫路徑。');
  if (forbiddenFile.test(normalized)) throw new Error('安全性規則禁止提交憑證、金鑰或環境設定檔。');
  return normalized;
}
async function git(args, options = {}) {
  try { return await execFileAsync('git', ['-C', readConfig().repoDir, ...args], { windowsHide: true, maxBuffer: 2 * 1024 * 1024, ...options }); }
  catch (error) { error.message = `${error.message}${error.stderr ? `\n${error.stderr}` : ''}`; throw error; }
}
async function output(args, options = {}) { return (await git(args, options)).stdout.trim(); }
async function withBusy(action) {
  if (busy) throw new Error('目前有另一項作業正在執行。');
  busy = true;
  try { return await action(); } finally { busy = false; }
}
async function status() {
  const [branch, entriesResult, head] = await Promise.all([
    output(['branch', '--show-current']).catch(() => '(detached)'),
    git(['status', '--porcelain=v1', '--untracked-files=all']),
    output(['rev-parse', '--short', 'HEAD']).catch(() => ''),
  ]);
  const entries = entriesResult.stdout.replace(/\r?\n$/, '');
  const files = entries ? entries.split(/\r?\n/).filter(Boolean).map((line) => ({ code: line.slice(0, 2).trim() || '??', path: line.slice(3), blocked: forbiddenFile.test(line.slice(3).replaceAll('\\', '/')) })) : [];
  let upstream = '';
  try { upstream = await output(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']); } catch { /* New local branches have no upstream. */ }
  let ahead = 0; let behind = 0;
  if (branch === 'main') {
    try {
      const counts = (await output(['rev-list', '--left-right', '--count', 'origin/main...HEAD'])).split(/\s+/).map(Number);
      [behind, ahead] = counts;
    } catch { /* Fetch origin/main from the refresh action to populate this comparison. */ }
  }
  return { repoDir: readConfig().repoDir, branch, head, upstream, ahead, behind, files, busy };
}
function validateReleaseVersion(value) {
  const version = String(value || '').trim().replace(/^V/, 'v');
  if (!/^v\d+\.\d+\.\d+$/.test(version)) throw new Error('版本號格式請使用 V1.0.8 或 v1.0.8。');
  return version;
}
function sshArgs(action, args = []) {
  const config = readConfig();
  if (!/^[A-Za-z0-9.-]+$/.test(config.ubuntuHost || '') || !/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(config.ubuntuUser || '')) throw new Error('請先設定有效的 Ubuntu 主機與 SSH 使用者。');
  const sshPort = Number(config.ubuntuPort);
  if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) throw new Error('SSH 連接埠格式錯誤。');
  const result = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-p', String(sshPort)];
  if (config.sshKeyPath) result.push('-o', 'IdentitiesOnly=yes', '-i', config.sshKeyPath);
  result.push(`${config.ubuntuUser}@${config.ubuntuHost}`, 'cnhcar', action, ...args);
  return result;
}
async function runRemote(action, args = []) {
  try { return await execFileAsync('ssh', sshArgs(action, args), { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 45 * 60 * 1000 }); }
  catch (error) { error.message = `${error.message}${error.stderr ? `\n${error.stderr}` : ''}`; throw error; }
}
function sshAgentHint(error) {
  const message = `${error.message || ''}\n${error.stderr || ''}`;
  if (/Identity file .* not accessible|FETCH_HEAD.*Permission denied|\.git[\\/]FETCH_HEAD/i.test(message)) return false;
  return /Permission denied \(publickey\)|could not open a connection to your authentication agent|The agent has no identities|sign_and_send_pubkey: signing failed|agent refused operation/i.test(message);
}
function sendOperationError(res, error, statusCode = 400) {
  res.status(statusCode).json({ error: error.message, ...(sshAgentHint(error) ? { sshAgentHint: true } : {}) });
}
async function getSshAgentStatus() {
  if (process.platform !== 'win32') return { supported: false, service: 'unsupported', identities: 0, loaded: false };
  const script = "$s=Get-Service ssh-agent -ErrorAction SilentlyContinue; if($s){$state=$s.Status.ToString();$start=(Get-CimInstance Win32_Service -Filter \"Name='ssh-agent'\" -ErrorAction SilentlyContinue).StartMode}else{$state='NotInstalled';$start='Unknown'}; $out=& ssh-add -l 2>&1; $code=$LASTEXITCODE; $count=0; if($code -eq 0){$count=@($out).Count}; [pscustomobject]@{service=$state; startup=$start; identities=$count; loaded=($count -gt 0); detail=if($code -eq 2){'agent-unavailable'}elseif($code -eq 1){'no-identities'}else{'ready'}}|ConvertTo-Json -Compress";
  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 });
  return { supported: true, ...JSON.parse(stdout.trim()) };
}
async function launchSshAgentHelper() {
  if (process.platform !== 'win32') throw new Error('SSH Agent 視窗功能僅支援 Windows。');
  const keyPath = readConfig().sshKeyPath;
  if (!keyPath) throw new Error('請先在系統設定填入 SSH 私鑰路徑，再啟動 Agent。');
  if (!fs.existsSync(keyPath)) throw new Error('找不到設定的 SSH 私鑰檔案，請確認路徑正確。');
  const helper = path.join(projectRoot, 'deploy', 'start-ssh-agent.ps1');
  const keyPathBase64 = Buffer.from(keyPath, 'utf16le').toString('base64');
  const command = `Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${helper}','-KeyPathBase64','${keyPathBase64}')`;
  await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 15_000 });
}
function requireLocalOrigin(req, res, next) {
  const host = req.get('host') || '';
  const origin = req.get('origin');
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host) || (origin && origin !== `http://${host}`)) return res.status(403).json({ error: '僅允許由本機管理中心操作。' });
  next();
}
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));
app.use(requireLocalOrigin);
app.use((req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Cache-Control', 'no-store'); next(); });
app.get('/api/local/config', (_req, res) => res.json(readConfig()));
app.get('/api/local/ssh-agent', async (_req, res) => {
  try { res.json({ ...await getSshAgentStatus(), keyConfigured: Boolean(readConfig().sshKeyPath) }); }
  catch (error) { res.status(500).json({ error: error.message }); }
});
app.post('/api/local/ssh-agent/start', async (_req, res) => {
  try { await launchSshAgentHelper(); res.status(202).json({ started: true }); }
  catch (error) { sendOperationError(res, error); }
});
app.put('/api/local/config', (req, res) => {
  const body = req.body || {};
  const repoDir = path.resolve(String(body.repoDir || ''));
  if (!fs.existsSync(path.join(repoDir, '.git'))) return res.status(400).json({ error: '專案路徑不是 Git 工作目錄。' });
  const next = { repoDir, ubuntuHost: String(body.ubuntuHost || '').trim(), ubuntuUser: String(body.ubuntuUser || '').trim(), ubuntuPort: Number(body.ubuntuPort || 22), sshKeyPath: String(body.sshKeyPath || '').trim(), appUrl: String(body.appUrl || '').trim(), appPort: Number(body.appPort || 80), additionalOrigins: String(body.additionalOrigins || '').trim() };
  if (!next.ubuntuHost) return res.status(400).json({ error: '請輸入 Ubuntu 主機。' });
  if (!next.ubuntuUser) return res.status(400).json({ error: '請輸入 SSH 使用者。' });
  if (!next.appUrl) return res.status(400).json({ error: '請輸入系統網址。' });
  if (!Number.isInteger(next.appPort) || !(next.appPort === 80 || (next.appPort >= 1024 && next.appPort <= 65535))) return res.status(400).json({ error: '系統 Port 僅能使用 80 或 1024–65535。' });
  if (next.ubuntuHost && !/^[A-Za-z0-9.-]+$/.test(next.ubuntuHost)) return res.status(400).json({ error: 'Ubuntu 主機名稱格式錯誤。' });
  if (next.sshKeyPath && !path.isAbsolute(next.sshKeyPath)) return res.status(400).json({ error: 'SSH 私鑰路徑必須是絕對路徑。' });
  saveConfig(next);
  res.json(next);
});
app.get('/api/git/status', async (_req, res) => { try { res.json(await status()); } catch (error) { res.status(400).json({ error: error.message }); } });
app.post('/api/git/refresh', async (_req, res) => {
  try { await withBusy(async () => { await git(['fetch', '--prune', 'origin', 'main', '--tags'], { timeout: 120_000 }); }); res.json(await status()); }
  catch (error) { sendOperationError(res, error); }
});
app.post('/api/git/push', async (_req, res) => {
  try {
    const result = await withBusy(async () => {
      const current = await status();
      if (current.branch !== 'main' || current.files.length) throw new Error('請先切到 main 並整理乾淨工作樹。');
      await git(['fetch', 'origin', 'main']);
      const head = await output(['rev-parse', 'HEAD']);
      const remote = await output(['rev-parse', 'origin/main']);
      const ancestor = await git(['merge-base', '--is-ancestor', 'origin/main', 'HEAD']).then(() => true).catch((error) => error.code === 1 ? false : Promise.reject(error));
      if (!ancestor) throw new Error(`GitHub main (${remote.slice(0, 12)}) 尚未合併到本機 main；未推送任何內容。`);
      if (head === remote) throw new Error('本機 main 已與 GitHub 同步。');
      await git(['push', 'origin', 'main']);
      return { commit: head, shortCommit: head.slice(0, 12) };
    });
    res.json(result);
  } catch (error) { sendOperationError(res, error); }
});
app.get('/api/git/diff', async (req, res) => {
  try {
    const file = safePath(String(req.query.file || ''));
    const staged = req.query.staged === 'true';
    let text = await output(['diff', ...(staged ? ['--cached'] : []), '--no-ext-diff', '--', file]);
    if (!text && !staged) {
      const absolute = path.resolve(readConfig().repoDir, file);
      const relative = path.relative(readConfig().repoDir, absolute);
      if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('檔案路徑超出專案目錄。');
      if (fs.existsSync(absolute)) {
        const content = fs.readFileSync(absolute);
        if (content.length > 100_000) throw new Error('檔案超過差異預覽大小限制。');
        text = content.includes(0) ? '[二進位檔案不提供文字預覽]' : `--- 新增檔案：${file}\n${content.toString('utf8')}`;
      }
    }
    res.json({ diff: text.slice(0, 100_000) });
  } catch (error) { sendOperationError(res, error); }
});
app.post('/api/git/commit-push', async (req, res) => {
  try {
    const result = await withBusy(async () => {
      const files = [...new Set((Array.isArray(req.body?.files) ? req.body.files : []).map(safePath))];
      const message = String(req.body?.message || '').trim();
      if (!files.length || files.length > 100) throw new Error('請選擇 1 到 100 個檔案。');
      if (!message || message.length > 160) throw new Error('請輸入 1 到 160 個字元的 commit 訊息。');
      if (await output(['branch', '--show-current']) !== 'main') throw new Error('目前分支不是 main，請先在本機切換至 main。');
      const availableFiles = new Set((await status()).files.map((file) => file.path));
      if (files.some((file) => !availableFiles.has(file))) throw new Error('檔案清單已變更，請重新檢查工作樹。');
      const staged = await git(['diff', '--cached', '--quiet']).then(() => false).catch((error) => error.code === 1 ? true : Promise.reject(error));
      if (staged) throw new Error('已存在預先暫存的檔案。請先在本機檢查並清除暫存區，再重新操作。');
      await git(['fetch', 'origin', 'main']);
      const remoteBefore = await output(['rev-parse', 'origin/main']);
      const readyToPush = await git(['merge-base', '--is-ancestor', 'origin/main', 'HEAD']).then(() => true).catch((error) => error.code === 1 ? false : Promise.reject(error));
      if (!readyToPush) throw new Error(`GitHub main (${remoteBefore.slice(0, 12)}) 尚未合併到本機 main，請先同步後再提交。`);
      await git(['add', '--', ...files]);
      try {
        await git(['diff', '--cached', '--check']);
        await git(['commit', '-m', message]);
      } catch (error) {
        await git(['reset', '--', ...files]).catch(() => {});
        throw error;
      }
      await git(['fetch', 'origin', 'main']);
      const head = await output(['rev-parse', 'HEAD']);
      const remote = await output(['rev-parse', 'origin/main']);
      const ancestor = await git(['merge-base', '--is-ancestor', 'origin/main', 'HEAD']).then(() => true).catch((error) => error.code === 1 ? false : Promise.reject(error));
      if (!ancestor) throw new Error(`commit 已在本機建立 (${head.slice(0, 12)})，但 GitHub main 已分歧 (${remote.slice(0, 12)})。請先手動整合後再推送。`);
      await git(['push', 'origin', 'main']);
      return { commit: head, shortCommit: head.slice(0, 12), message };
    });
    res.json(result);
  } catch (error) { sendOperationError(res, error); }
});
app.post('/api/releases/publish', async (req, res) => {
  try {
    const result = await withBusy(async () => {
      const version = validateReleaseVersion(req.body?.version);
      if ((await status()).branch !== 'main' || (await status()).files.length) throw new Error('發布版本前請切到 main 並整理乾淨工作樹。');
      await git(['fetch', '--prune', 'origin', 'main', '--tags']);
      const head = await output(['rev-parse', 'HEAD']);
      const remote = await output(['rev-parse', 'origin/main']);
      if (head !== remote) throw new Error('本機 main 尚未與 GitHub main 同步，請先成功推送 commit。');
      const exists = await git(['show-ref', '--verify', '--quiet', `refs/tags/${version}`]).then(() => true).catch((error) => error.code === 1 ? false : Promise.reject(error));
      if (exists) throw new Error(`版本 ${version} 已存在，不能覆寫。`);
      await git(['tag', '-a', version, head, '-m', `Release ${version}`]);
      try { await git(['push', 'origin', `refs/tags/${version}`]); }
      catch (error) { await git(['tag', '-d', version]).catch(() => {}); throw error; }
      return { version, commit: head, shortCommit: head.slice(0, 12) };
    });
    res.json(result);
  } catch (error) { sendOperationError(res, error); }
});
app.get('/api/releases', async (_req, res) => {
  try {
    const tags = (await output(['tag', '--sort=-version:refname'])).split(/\r?\n/).filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
    res.json({ tags });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/ubuntu/action', async (req, res) => {
  const { action } = req.body || {};
  const allowed = ['status', 'start', 'stop', 'restart', 'backup', 'backups', 'backup-delete', 'logs', 'restore'];
  if (!allowed.includes(action)) return res.status(400).json({ error: '不支援的維護操作。' });
  try {
    let args = [];
    const operator = Buffer.from(process.env.USERNAME || process.env.USER || 'Windows user', 'utf8').toString('base64');
    if (action === 'backup') args = [operator];
    if (action === 'logs') args = [/^(db|migrate|api|web)$/.test(req.body.service || '') ? req.body.service : 'api'];
    if (action === 'restore') {
      if (req.body.confirmation !== 'RESTORE' || !/^cnhcar-[0-9TZ]+\.dump$/.test(req.body.filename || '')) throw new Error('還原前請輸入 RESTORE 並選擇有效備份。');
      args = [req.body.filename, 'RESTORE', operator];
    }
    if (action === 'backup-delete') {
      if (!/^cnhcar-[0-9TZ]+\.dump$/.test(req.body.filename || '')) throw new Error('刪除前請選擇有效備份。');
      args = [req.body.filename, operator];
    }
    const { stdout, stderr } = await withBusy(() => runRemote(action, args));
    res.json({ output: `${stdout}${stderr}` });
  } catch (error) { sendOperationError(res, error, 502); }
});
app.post('/api/ubuntu/network', async (req, res) => {
  const settings = readConfig();
  const appPort = Number(settings.appPort);
  const primary = String(settings.appUrl || '');
  const additionalValues = String(settings.additionalOrigins || '').split(',').map((item) => item.trim()).filter(Boolean);
  const values = [primary, ...additionalValues];
  const origins = [];
  if (!Number.isInteger(appPort) || !(appPort === 80 || (appPort >= 1024 && appPort <= 65535))) return res.status(400).json({ error: '系統 Port 僅能使用 80 或 1024–65535。' });
  try {
    for (const value of values) {
      const url = new URL(value);
      if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || Number(url.port || 80) !== appPort || !/^[A-Za-z0-9.-]+$/.test(url.hostname)) throw new Error();
      if (!origins.includes(url.origin)) origins.push(url.origin);
    }
    if (!origins.length || origins[0] !== new URL(primary).origin) throw new Error();
  } catch { return res.status(400).json({ error: '網址必須是符合系統 Port 的 http origin，例如 http://192.168.1.86。' }); }
  const additional = origins.slice(1).map((origin) => origin.replaceAll(',', '')).join(',');
  try {
    const { stdout, stderr } = await withBusy(() => runRemote('configure-network', [String(appPort), origins[0], additional || '-']));
    res.json({ output: `${stdout}${stderr}` });
  } catch (error) { sendOperationError(res, error, 502); }
});
app.post('/api/ubuntu/deploy', async (req, res) => {
  try {
    const version = validateReleaseVersion(req.body?.tag);
    const { stdout, stderr } = await withBusy(() => runRemote('deploy', [version]));
    res.json({ tag: version, output: `${stdout}${stderr}` });
  } catch (error) { sendOperationError(res, error, 502); }
});
app.get('/api/ubuntu/backups/:filename/download', (req, res) => {
  const filename = req.params.filename;
  if (!/^cnhcar-[0-9TZ]+\.dump$/.test(filename)) return res.status(400).json({ error: '備份檔名無效。' });
  const child = spawn('ssh', sshArgs('backup-download', [filename]), { windowsHide: true });
  child.on('error', (error) => { if (!res.headersSent) res.status(502).json({ error: error.message }); });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  child.stdout.pipe(res);
  child.on('close', (code) => { if (code !== 0) res.destroy(); });
});
app.use(express.static(frontendRoot, { index: 'local-manager.html', etag: false, maxAge: 0 }));
app.get('*', (_req, res) => res.sendFile(path.join(frontendRoot, 'local-manager.html')));
app.listen(port, '127.0.0.1', () => console.log(`CNHCAR local manager: http://127.0.0.1:${port}`));
