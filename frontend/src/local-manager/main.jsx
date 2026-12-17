import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, Database, Globe2, RefreshCw } from 'lucide-react';
import './local-manager.css';

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}) }, ...options });
  const body = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    const failure = new Error(body?.error || `操作失敗（HTTP ${response.status}）`);
    failure.sshAgentHint = Boolean(body?.sshAgentHint);
    failure.stderr = body?.stderr || '';
    throw failure;
  }
  return body;
}

const featureInfo = {
  worktree: { title: '整理工作樹', eyebrow: 'LOCAL WORKTREE', description: '檢查本機修改、查看差異，並提交及推送至 GitHub。' },
  versions: { title: '建立版本標籤', eyebrow: 'PUBLISH VERSION', description: '確認 main 已同步，再建立 GitHub 版本標籤。' },
  deploy: { title: '部署版本', eyebrow: 'UBUNTU DEPLOYMENT', description: '選擇已發布的版本，更新 Ubuntu 上執行的系統。' },
  services: { title: 'Ubuntu 維護', eyebrow: 'SERVICE OPERATIONS', description: '查看服務狀態和日誌，或啟動、停止及重新啟動服務。' },
  backups: { title: '備份與還原', eyebrow: 'DATABASE BACKUPS', description: '管理資料庫備份，並在需要時還原資料。' },
  settings: { title: '系統設定', eyebrow: 'CONNECTION SETTINGS', description: '設定本機專案目錄、Ubuntu SSH 連線及系統網址。' },
};

const serviceInfo = [
  { id: 'api', label: 'API', Icon: Activity },
  { id: 'web', label: '網站', Icon: Globe2 },
  { id: 'db', label: '資料庫', Icon: Database },
  { id: 'migrate', label: '資料庫遷移', Icon: RefreshCw },
];

function formatBackupCreatedAt(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text);
  const date = new Date(hasTimezone ? text : `${text.replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime())) return text;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type) => parts.find((item) => item.type === type)?.value || '';
  return `${Number(part('year')) - 1911}/${part('month')}/${part('day')} ${part('hour')}:${part('minute')}`;
}

function parseComposeStatus(raw) {
  const source = String(raw || '').trim();
  if (!source) return [];
  let records;
  try {
    const parsed = JSON.parse(source);
    records = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    records = source.split(/\r?\n/).filter(Boolean).flatMap((line) => {
      try { const parsed = JSON.parse(line); return Array.isArray(parsed) ? parsed : [parsed]; } catch { return []; }
    });
  }
  if (records.length) {
    return records.map((record) => {
      const service = String(record.Service || record.service || record.Name || record.name || '').replace(/^cnhcar[-_]/, '').replace(/[-_]\d+$/, '');
      const status = String(record.Status || record.status || '').toLowerCase();
      const state = String(record.State || record.state || '').toLowerCase() || (status.startsWith('up ') ? 'running' : status.startsWith('exited') ? 'exited' : '');
      const exitMatch = status.match(/exited\s*\((-?\d+)\)/i);
      return {
        service,
        state,
        health: String(record.Health || record.health || status.match(/\((healthy|unhealthy)\)/i)?.[1] || '').toLowerCase(),
        exitCode: Number(record.ExitCode ?? record.exitCode ?? exitMatch?.[1] ?? NaN),
        raw: record,
      };
    }).filter((record) => record.service);
  }

  // Older Compose versions and existing control installs can return the human table instead of JSON.
  const rows = source.split(/(?=\bcnhcar[-_](?:api|web|db|migrate)[-_]\d+\b)/i).slice(1);
  return rows.map((row) => {
    const name = row.match(/^\s*cnhcar[-_]((?:api|web|db|migrate))[-_]\d+\b/i)?.[1]?.toLowerCase();
    const exited = row.match(/\bExited\s*\((-?\d+)\)/i);
    const running = /\bUp\s+\d+/i.test(row);
    const health = row.match(/\((healthy|unhealthy)\)/i)?.[1]?.toLowerCase() || (/(?:health|healthcheck)[:= ]+starting/i.test(row) ? 'starting' : '');
    return {
      service: name,
      state: exited ? 'exited' : running ? 'running' : '',
      health,
      exitCode: Number(exited?.[1] ?? NaN),
      raw: row.trim(),
    };
  }).filter((record) => record.service);
}

function describeService(record) {
  if (!record) return { label: '沒有回報狀態', tone: 'bad' };
  if (record.service === 'migrate') {
    if (record.state === 'running') return { label: '執行中', tone: 'working' };
    if (record.state === 'exited' && record.exitCode === 0) return { label: '最近一次已完成', tone: 'good' };
    if (record.state === 'exited' && Number.isFinite(record.exitCode) && record.exitCode !== 0) return { label: '最近一次失敗', tone: 'bad' };
  }
  if (record.health === 'unhealthy' || ['dead', 'restarting'].includes(record.state)) return { label: '異常', tone: 'bad' };
  if (record.health === 'starting' || ['created', 'paused'].includes(record.state)) return { label: '啟動中', tone: 'working' };
  if (record.state === 'running' && record.health === 'healthy') return { label: '運作正常', tone: 'good' };
  if (record.state === 'running') return { label: '執行中', tone: 'working' };
  if (record.state === 'exited') return { label: '已停止', tone: record.exitCode === 0 ? 'muted' : 'bad' };
  return { label: '狀態未知', tone: 'unknown' };
}

function summarizeServiceHealth(records, failed = false) {
  if (failed || !records.length) return { tone: 'unknown', label: '無法判定', message: '無法取得可辨識的 Ubuntu 服務狀態，請確認連線後重新檢查。' };
  const byService = new Map(records.map((record) => [record.service, record]));
  const states = serviceInfo.map((item) => {
    const record = byService.get(item.id);
    if (!record) return { tone: 'bad' };
    if (item.id === 'migrate') {
      if (record.state === 'exited' && record.exitCode === 0) return { tone: 'good' };
      if (record.state === 'running') return { tone: 'working' };
      if (record.state === 'exited' || ['dead', 'restarting'].includes(record.state)) return { tone: 'bad' };
      return { tone: 'unknown' };
    }
    if (record.health === 'unhealthy' || ['exited', 'dead', 'restarting', 'paused'].includes(record.state)) return { tone: 'bad' };
    if (record.state === 'running' && record.health === 'healthy') return { tone: 'good' };
    if (record.state === 'created' || record.health === 'starting') return { tone: 'working' };
    return { tone: 'unknown' };
  });
  if (states.some((item) => item.tone === 'bad')) return { tone: 'bad', label: '服務異常', message: '有服務停止、健康檢查失敗或遷移作業未成功。請查看標紅服務的日誌。' };
  if (states.some((item) => item.tone === 'unknown')) return { tone: 'unknown', label: '無法完整判定', message: '部分服務狀態資料不足；請重新檢查或查看該服務日誌。' };
  if (states.some((item) => item.tone === 'working')) return { tone: 'working', label: '服務啟動中', message: '服務正在啟動或執行遷移，請稍後重新檢查。' };
  return { tone: 'good', label: '服務運作正常', message: '所有服務健康，資料庫遷移也已成功完成；目前不需要查看日誌。' };
}

function summarizeLogs(raw) {
  const lines = String(raw || '').split(/\r?\n/).filter((line) => line.trim());
  const errorLines = lines.filter((line) => /\b(error|fatal|panic|failed|failure|exception)\b/i.test(line));
  const warningLines = lines.filter((line) => /\b(warn|warning)\b/i.test(line));
  const explanations = [
    [/ECONNREFUSED|connection refused/i, '連線被拒絕：目標服務可能尚未啟動，或連線位置設定不正確。'],
    [/password authentication failed/i, '資料庫拒絕登入：請檢查資料庫連線設定。'],
    [/\bETIMEDOUT\b|timed? ?out/i, '連線或作業逾時：服務可能沒有及時回應。'],
    [/EADDRINUSE|address already in use/i, '連接埠已被占用：可能有另一個程式正在使用相同連接埠。'],
    [/relation .* does not exist|table .* does not exist/i, '找不到資料表：資料庫結構可能尚未完成更新。'],
    [/out of memory|heap out of memory/i, '記憶體不足：服務可能因可用記憶體不足而中斷。'],
  ];
  const matched = explanations.filter(([pattern]) => pattern.test(raw || '')).map(([, message]) => message);
  let headline;
  if (errorLines.length || warningLines.length) {
    headline = `最近 ${lines.length} 行日誌中，找到 ${errorLines.length} 行錯誤、${warningLines.length} 行警告。`;
  } else {
    headline = `已讀取最近 ${lines.length} 行日誌，沒有辨識到常見的錯誤或警告標記。`;
  }
  return { headline, explanations: matched, errorLines: errorLines.slice(-3), warningLines: warningLines.slice(-3), lineCount: lines.length };
}

function LocalManager() {
  const [config, setConfig] = useState(null);
  const [git, setGit] = useState(null);
  const [tags, setTags] = useState([]);
  const [selected, setSelected] = useState([]);
  const [message, setMessage] = useState('');
  const [version, setVersion] = useState('');
  const [deployTag, setDeployTag] = useState('');
  const [page, setPage] = useState('home');
  const [results, setResults] = useState({});
  const [loadError, setLoadError] = useState('');
  const [backupsLoaded, setBackupsLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [service, setService] = useState('api');
  const [backups, setBackups] = useState([]);
  const [diff, setDiff] = useState(null);
  const [agentStatus, setAgentStatus] = useState(null);

  function setResult(target, result) {
    setResults((current) => ({ ...current, [target]: result }));
  }
  async function loadAll() {
    const [settings, status] = await Promise.all([api('/api/local/config'), api('/api/git/status')]);
    setConfig(settings); setGit(status);
  }
  async function checkSshAgent() {
    const status = await api('/api/local/ssh-agent');
    setAgentStatus(status);
    return status;
  }
  async function startSshAgent(target = 'settings') {
    try {
      await api('/api/local/ssh-agent/start', { method: 'POST', body: '{}' });
      setResult(target, { kind: 'pending', message: '已開啟系統權限視窗。請在新視窗確認，並輸入私鑰密碼（如果有）。' });
      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const status = await checkSshAgent();
        if (status.loaded) {
          setResult(target, { kind: 'success', message: `SSH Agent 已載入 ${status.identities} 把金鑰。管理中心的私鑰路徑設定保持不變。` });
          return;
        }
      }
      setResult(target, { kind: 'error', message: '尚未偵測到已載入的金鑰。請確認新開啟的 PowerShell 視窗是否完成載入；若取消了權限提示，請再按一次啟動。' });
    } catch (failure) {
      setResult(target, { kind: 'error', message: failure.message });
    }
  }
  async function refreshGit() {
    const status = await api('/api/git/refresh', { method: 'POST', body: '{}' });
    setGit(status); setSelected([]);
    return status;
  }
  async function loadTags({ sync = false } = {}) {
    if (sync) await refreshGit();
    const result = await api('/api/releases');
    setTags(result.tags || []);
    if (result.tags?.[0]) setDeployTag((current) => current || result.tags[0]);
    return result.tags || [];
  }
  async function act(target, label, operation, action = '') {
    setBusy(true); setResult(target, { kind: 'pending', message: `${label}中…` });
    try {
      const result = await operation();
      setResult(target, { kind: 'success', action: result?.action || '', message: result?.message || result?.output || `${label}完成。`, raw: result?.raw ?? result?.output ?? '' });
      await loadAll();
      return result;
    } catch (failure) {
      const [message, ...details] = String(failure.message || '操作失敗。').split(/\r?\n/);
      setResult(target, { kind: 'error', action, message, raw: failure.stderr || details.join('\n'), sshAgentHint: failure.sshAgentHint });
      try { await loadAll(); } catch { /* Keep the original operation error visible. */ }
      return null;
    } finally { setBusy(false); }
  }
  useEffect(() => {
    Promise.all([loadAll(), loadTags()]).catch((failure) => setLoadError(failure.message));
  }, []);

  async function showDiff(file) {
    try {
      const result = await api(`/api/git/diff?file=${encodeURIComponent(file.path)}`);
      setDiff({ path: file.path, text: result.diff });
    } catch (failure) { setResult('worktree', { kind: 'error', message: failure.message }); }
  }
  async function commitPush() {
    if (!selected.length || !message.trim()) { setResult('worktree', { kind: 'error', message: '請選擇要提交的檔案並輸入 commit 訊息。' }); return; }
    if (!window.confirm(`確認提交所選檔案並推送 main 至 GitHub？\n\n${selected.join('\n')}`)) return;
    await act('worktree', '提交並推送', async () => {
      const result = await api('/api/git/commit-push', { method: 'POST', body: JSON.stringify({ files: selected, message }) });
      setMessage(''); setSelected([]);
      return { message: `已推送 ${result.shortCommit}：${result.message}` };
    });
  }
  async function pushExisting() {
    if (!window.confirm('本機 main 有尚未推送的 commit。確認推送現有 commit 至 GitHub？')) return;
    await act('worktree', '推送現有 commit', async () => {
      const result = await api('/api/git/push', { method: 'POST', body: '{}' });
      return { message: `已推送 ${result.shortCommit} 至 GitHub main。` };
    });
  }
  async function readGitHubVersions() {
    await act('versions', '讀取 GitHub 版本', async () => {
      await refreshGit();
      const availableTags = await loadTags();
      return { message: `已從 GitHub 同步 ${availableTags.length} 個版本標籤。` };
    });
  }
  async function publish() {
    if (!window.confirm(`確認將 ${version} 標記在 GitHub main，並發布版本標籤？`)) return;
    await act('versions', '發布版本', async () => {
      const result = await api('/api/releases/publish', { method: 'POST', body: JSON.stringify({ version }) });
      setVersion(''); await loadTags(); setDeployTag(result.version);
      return { message: `版本 ${result.version} 已發布，來源提交 ${result.shortCommit}。` };
    });
  }
  async function remoteAction(action, extra = {}, target = 'services') {
    return act(target, action === 'status' ? '讀取服務狀態' : action === 'logs' ? '讀取日誌' : ({ backup: '建立資料庫備份', backups: '讀取備份清單', restore: '還原資料庫', 'backup-delete': '刪除資料庫備份', start: '啟動服務', restart: '重新啟動服務', stop: '停止服務' }[action] || action), async () => {
      const result = await api('/api/ubuntu/action', { method: 'POST', body: JSON.stringify({ action, ...extra }) });
      if (action === 'backups') {
        const items = result.output.split(/\r?\n/).filter(Boolean).map((line) => {
          const [filename, size, createdAt] = line.split('\t');
          return { filename, size: Number(size) || 0, createdAt };
        });
        setBackups(items);
        setBackupsLoaded(true);
        return { action, message: items.length ? `找到 ${items.length} 份資料庫備份。` : '目前沒有資料庫備份。', raw: result.output };
      }
      if (action === 'backup' || action === 'restore' || action === 'backup-delete') {
        const list = await api('/api/ubuntu/action', { method: 'POST', body: JSON.stringify({ action: 'backups' }) });
        setBackups(list.output.split(/\r?\n/).filter(Boolean).map((line) => {
          const [filename, size, createdAt] = line.split('\t');
          return { filename, size: Number(size) || 0, createdAt };
        }));
        setBackupsLoaded(true);
      }
      const message = action === 'status' ? '已讀取各服務目前狀態。'
        : action === 'backup' ? '資料庫備份已建立，備份清單已更新。'
          : action === 'restore' ? '資料庫已還原，備份清單已更新。'
            : action === 'backup-delete' ? '資料庫備份已刪除，備份清單已更新。'
            : undefined;
      return { action, message, output: result.output };
    }, action);
  }
  async function deploy() {
    if (!deployTag || !window.confirm(`確定先同步 Ubuntu 控制程式、備份資料庫，並將 Ubuntu 更新至 ${deployTag}？`)) return;
    await act('deploy', `部署 ${deployTag}`, async () => {
      const result = await api('/api/ubuntu/deploy', { method: 'POST', body: JSON.stringify({ tag: deployTag }) });
      return { message: result.output || `已完成 ${deployTag} 部署。`, raw: result.output };
    });
  }
  async function saveSettings(event) {
    event.preventDefault();
    await act('settings', '儲存設定', async () => {
      const result = await api('/api/local/config', { method: 'PUT', body: JSON.stringify(config) });
      setConfig(result);
      return { message: '連線設定已儲存。' };
    });
  }
  async function updateNetwork() {
    await act('settings', '更新主系統網路設定', async () => {
      const saved = await api('/api/local/config', { method: 'PUT', body: JSON.stringify(config) });
      setConfig(saved);
      const result = await api('/api/ubuntu/network', { method: 'POST', body: '{}' });
      return { message: result.output || '主系統網路設定已更新。', raw: result.output };
    });
  }
  const commitCandidates = git?.files.filter((file) => !file.blocked) || [];
  const allCandidatesSelected = commitCandidates.length > 0 && commitCandidates.every((file) => selected.includes(file.path));
  function openPage(next) {
    setPage(next); setLoadError('');
    if (next === 'settings') checkSshAgent().catch(() => setAgentStatus(null));
    if (next === 'deploy') loadTags().catch((failure) => setResult('deploy', { kind: 'error', message: failure.message }));
    if (next === 'services') remoteAction('status');
    if (next === 'backups') remoteAction('backups', {}, 'backups');
  }

  if (!config || !git) return <main className="local-shell"><section className="local-panel">正在載入管理中心…{loadError && <p className="local-alert error">{loadError}</p>}</section></main>;

  function renderResult(target) {
    const result = results[target];
    if (!result) return null;
    const showRaw = Boolean(result.raw && (result.action === 'logs' || result.action === 'status' || result.kind === 'error' || (result.action !== 'backups' && result.raw !== result.message)));
    const statusRecords = target === 'services' && result.action === 'status' ? parseComposeStatus(result.raw) : [];
    const isServiceStatus = target === 'services' && result.action === 'status';
    const serviceHealth = isServiceStatus ? summarizeServiceHealth(statusRecords, result.kind === 'error') : null;
    const logSummary = target === 'services' && result.action === 'logs' ? summarizeLogs(result.raw) : null;
    return <section className={`feature-result ${result.kind === 'error' ? 'is-error' : ''} ${result.kind === 'pending' ? 'is-pending' : ''}`} aria-live="polite">
      <p className="eyebrow">{result.kind === 'pending' ? '正在處理' : result.kind === 'error' ? '操作未完成' : '操作結果'}</p>
      {logSummary ? <>
        <h3>{logSummary.headline}</h3>
        {logSummary.explanations.length > 0 && <ul className="plain-explanations">{logSummary.explanations.map((item) => <li key={item}>{item}</li>)}</ul>}
        {logSummary.errorLines.length > 0 && <div className="log-highlights"><strong>錯誤行摘錄</strong>{logSummary.errorLines.map((line, index) => <p key={`e-${index}`}>{line}</p>)}</div>}
        {logSummary.warningLines.length > 0 && <div className="log-highlights"><strong>警告行摘錄</strong>{logSummary.warningLines.map((line, index) => <p key={`w-${index}`}>{line}</p>)}</div>}
      </> : <p className="result-message">{result.message}</p>}
      {result.sshAgentHint && <div className="agent-help"><p>SSH 公鑰驗證沒有成功。若私鑰有密碼，啟動 Agent 並載入私鑰後可再試一次；若仍失敗，請確認 GitHub／Ubuntu 已登記對應公鑰及帳號。</p><button type="button" disabled={busy} onClick={() => startSshAgent(target)}>啟動 SSH Agent 並載入私鑰</button></div>}
      {serviceHealth && <div className={`overall-health health-${serviceHealth.tone}`} role="status"><span className="health-light" aria-hidden="true" /><div><strong>{serviceHealth.label}</strong><p>{serviceHealth.message}</p></div></div>}
      {statusRecords.length > 0 && <div className="service-status-grid">{serviceInfo.map((item) => {
        const record = statusRecords.find((entry) => entry.service === item.id);
        const state = describeService(record);
        const Icon = item.Icon;
        return <article className={`service-status-card status-card-${state.tone}`} key={item.id}>
          <div className="service-card-heading"><span className={`service-icon status-${state.tone}`}><Icon size={19} strokeWidth={2.1} aria-hidden="true" /></span><span className="service-card-name">{item.label}</span></div>
          <strong className={`status-${state.tone}`}><i className="service-light" aria-hidden="true" />{state.label}</strong>
          {record && <small>{[record.state === 'running' ? '運作中' : record.state === 'exited' ? '已結束' : record.state, record.health && `健康檢查：${record.health}`, record.service === 'migrate' && record.state === 'exited' && record.exitCode === 0 ? '結束代碼 0' : ''].filter(Boolean).join(' · ')}</small>}
          {state.tone === 'bad' && item.id !== 'migrate' && <button type="button" disabled={busy} onClick={() => remoteAction('logs', { service: item.id })}>查看此服務日誌</button>}
        </article>;
      })}</div>}
      {isServiceStatus && statusRecords.length === 0 && <p className="help">目前沒有可辨識的服務狀態資料。可重新檢查，或展開技術輸出查看細節。</p>}
      {showRaw && <details className="raw-output"><summary>{result.kind === 'error' ? '查看錯誤細節' : '查看原始日誌／技術輸出'}</summary><pre>{result.raw || '沒有額外輸出。'}</pre></details>}
    </section>;
  }

  if (page === 'home') {
    const cards = [
      { id: 'worktree', icon: '01', meta: git.files.length ? `${git.files.length} 項尚未提交` : '工作樹乾淨', description: '一次整理、提交並推送' },
      { id: 'versions', icon: '02', meta: `${tags.length} 個版本標籤`, description: '建立 GitHub 發布版本' },
      { id: 'deploy', icon: '03', meta: deployTag || '選擇發布版本', description: '更新 Ubuntu 上的系統' },
      { id: 'services', icon: '04', meta: '狀態、日誌與啟停', description: '查看及維護 Ubuntu 服務' },
      { id: 'backups', icon: '05', meta: backupsLoaded ? `${backups.length} 份資料庫備份` : '建立、下載或還原資料', description: '管理資料庫備份' },
      { id: 'settings', icon: '06', meta: config.ubuntuHost ? `${config.ubuntuUser}@${config.ubuntuHost}` : '尚未設定 Ubuntu', description: '管理 SSH 連線與系統網址' },
    ];
    return <main className="local-shell home-shell">
      <header className="home-header"><div><p className="eyebrow">CNHCAR · LOCAL RELEASE MANAGER</p><h1>管理中心</h1><p>選擇要處理的工作，操作結果會留在各自的功能頁。</p></div></header>
      {loadError && <div className="local-alert error">{loadError}</div>}
      <nav className="feature-grid" aria-label="管理功能">
        {cards.map((card) => <button className="feature-card" key={card.id} onClick={() => openPage(card.id)}>
          <span className="feature-number">{card.icon}</span><span className="feature-card-title">{featureInfo[card.id].title}</span><span className="feature-card-description">{card.description}</span><span className="feature-card-meta">{card.meta}</span><span className="feature-card-arrow" aria-hidden="true">→</span>
        </button>)}
      </nav>
    </main>;
  }

  const current = featureInfo[page];
  return <main className="local-shell feature-shell">
    <header className="feature-header"><button className="back-button" disabled={busy} onClick={() => setPage('home')}>← 所有功能</button><div><p className="eyebrow">{current.eyebrow}</p><h1>{current.title}</h1><p>{current.description}</p></div></header>

    {page === 'worktree' && <section className="local-panel">
      <div className="section-title"><div><h2>本機修改</h2><p className="help">固定發布流程：全選可提交的修改並推送 main → 建立版本標籤 → 部署。請先查看差異；禁止提交的憑證檔會排除。</p></div><div className="button-row"><button disabled={busy || !commitCandidates.length} onClick={() => setSelected(allCandidatesSelected ? [] : commitCandidates.map((file) => file.path))}>{allCandidatesSelected ? '取消全選' : '全選可提交檔案'}</button><button disabled={busy} onClick={() => act('worktree', '重新檢查工作樹', async () => { const status = await refreshGit(); return { message: `檢查完成，目前有 ${status.files.length} 個待處理檔案。` }; })}>重新檢查</button></div></div>
      {git.files.length > 0 && <p className="selection-count">已選 {selected.length} / {commitCandidates.length} 個可提交檔案；工作樹還有 {git.files.length} 項未提交修改。</p>}
      <div className="repo-meta"><span>專案：<code>{git.repoDir}</code></span><span>分支：<strong>{git.branch}</strong></span><span>目前提交：<code>{git.head}</code></span><span>相對 GitHub main：領先 {git.ahead}、落後 {git.behind}</span></div>
      {git.branch !== 'main' && <p className="warning">目前不是 main 分支；請先在本機切換至 main，系統不會自動切換。</p>}
      <div className="file-list">{git.files.length ? git.files.map((file) => <div className="file-item" key={file.path}><input type="checkbox" disabled={file.blocked || busy} checked={selected.includes(file.path)} onChange={(event) => setSelected((items) => event.target.checked ? [...items, file.path] : items.filter((item) => item !== file.path))} /><span className="file-code">{file.code}</span><span className="file-path">{file.path}</span><button type="button" disabled={file.blocked || busy} onClick={() => showDiff(file)}>查看差異</button>{file.blocked && <b>禁止提交憑證檔</b>}</div>) : <p className="empty">工作樹乾淨。修改並測試功能後，回到此處檢查。</p>}</div>
      {diff && <div className="diff-view"><div><strong>{diff.path}</strong><button onClick={() => setDiff(null)}>關閉</button></div><pre>{diff.text || '沒有文字差異。'}</pre></div>}
      <div className="publish-row"><label className="field-label">Commit 訊息<input value={message} onChange={(event) => setMessage(event.target.value)} placeholder="描述這次修改" maxLength={160} /></label><button className="primary" disabled={busy || !selected.length || git.branch !== 'main'} onClick={commitPush}>提交所選檔案並推送 main</button></div>
      {!git.files.length && git.ahead > 0 && <button disabled={busy || git.branch !== 'main'} onClick={pushExisting}>推送本機尚未發布的 commit</button>}
      {renderResult('worktree')}
    </section>}

    {page === 'versions' && <section className="local-panel">
      <div className="section-title"><div><h2>發布版本標籤</h2><p className="help">每次更新都依序發布新標籤並部署。發布內容是已推送至 GitHub 的 main；發布前請先整理完所有修改並確認工作樹乾淨。標籤發布後不可覆寫。</p></div><button disabled={busy} onClick={readGitHubVersions}>{busy ? '讀取中…' : '同步 GitHub 版本'}</button></div>
      {git.files.length > 0 && <p className="warning release-blocker">還有 {git.files.length} 項未提交修改，現在不能發布。請回到「整理工作樹」，全選可提交檔案並推送 main。{git.files.some((file) => file.blocked) && ' 被保護的憑證檔不能提交，請先移出工作目錄或還原。'} <button type="button" onClick={() => setPage('worktree')}>前往整理</button></p>}
      <div className="publish-row"><label className="field-label">新版本號<input value={version} onChange={(event) => setVersion(event.target.value)} placeholder="V1.0.8" pattern="[vV][0-9]+\.[0-9]+\.[0-9]+" /></label><button className="primary" disabled={busy || !version || git.files.length > 0 || git.branch !== 'main'} onClick={publish}>建立並推送版本標籤</button></div>
      <div className="tag-list"><strong>最新已發布版本</strong>{tags[0] ? <span>{tags[0]}</span> : <span>尚未發布版本</span>}</div>
      {renderResult('versions')}
    </section>}

    {page === 'deploy' && <section className="local-panel">
      <div className="section-title"><div><h2>選擇要部署的版本</h2><p className="help">每次部署會先同步 Ubuntu 控制程式，再建立資料庫備份；若主系統更新失敗，系統會嘗試回復。</p></div><button disabled={busy} onClick={() => act('deploy', '讀取發布版本', async () => { const list = await loadTags({ sync: true }); return { message: `已同步 ${list.length} 個可部署版本。` }; })}>重新讀取版本</button></div>
      <div className="publish-row"><label className="field-label">部署版本<select value={deployTag} onChange={(event) => setDeployTag(event.target.value)}><option value="">請選擇版本</option>{tags.map((tag) => <option key={tag}>{tag}</option>)}</select></label><button className="primary" disabled={busy || !deployTag} onClick={deploy}>備份資料庫並部署</button></div>
      {renderResult('deploy')}
    </section>}

    {page === 'services' && <section className="local-panel">
      <div className="section-title"><div><h2>服務操作</h2><p className="help">進入此頁會自動檢查服務；日誌顯示最近 120 行。</p></div></div>
      <div className="button-row service-actions"><button disabled={busy} onClick={() => remoteAction('status')}>重新檢查狀態</button><button disabled={busy} onClick={() => remoteAction('start')}>啟動</button><button disabled={busy} onClick={() => remoteAction('restart')}>重新啟動</button><button disabled={busy} onClick={() => window.confirm('確定停止 Ubuntu 上的系統服務？') && remoteAction('stop')}>停止</button></div>
      <div className="inline-controls"><label className="field-label">要查看日誌的服務<select value={service} onChange={(event) => setService(event.target.value)}>{serviceInfo.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label><button disabled={busy} onClick={() => remoteAction('logs', { service })}>讀取日誌</button></div>
      {renderResult('services')}
    </section>}

    {page === 'backups' && <section className="local-panel">
      <div className="section-title"><div><h2>資料庫備份</h2><p className="help">目前管理目標：{config.ubuntuHost || '尚未設定'}。此頁只操作這台 Ubuntu 上的測試資料庫，不會連接離線安裝包的公司伺服器。備份不會自動刪除；若要防範主機或硬碟故障，請下載並另存到其他位置。</p></div><button disabled={busy} onClick={() => remoteAction('backups', {}, 'backups')}>重新整理清單</button></div>
      <button className="primary" disabled={busy} onClick={() => remoteAction('backup', {}, 'backups')}>建立資料庫備份</button>
      <div className="backup-list">{backups.length ? backups.map((backup) => <div className="backup-item" key={backup.filename}><div><strong>{formatBackupCreatedAt(backup.createdAt) || backup.filename}</strong><span>{backup.filename} · {backup.size ? `${(backup.size / 1024 / 1024).toFixed(2)} MB` : '大小未知'}</span></div><div className="backup-actions"><a className="button-link" href={`/api/ubuntu/backups/${encodeURIComponent(backup.filename)}/download`} download>下載到其他位置</a><button disabled={busy} onClick={() => window.confirm(`目標主機：${config.ubuntuHost}\n\n還原 ${backup.filename} 會覆蓋這台主機的資料庫。作業前會自動備份目前資料。`) && window.prompt('請輸入 RESTORE 確認還原') === 'RESTORE' && remoteAction('restore', { filename: backup.filename, confirmation: 'RESTORE' }, 'backups')}>還原</button><button disabled={busy} onClick={() => window.confirm(`目標主機：${config.ubuntuHost}\n\n確定刪除資料庫備份 ${backup.filename}？刪除後無法復原。`) && remoteAction('backup-delete', { filename: backup.filename }, 'backups')}>刪除</button></div></div>) : <p className="empty">目前沒有備份。建立備份後，這裡會出現下載與還原選項。</p>}</div>
      <p className="recovery-note"><strong>主機故障時：</strong>同一台 Ubuntu 上的備份可能一起遺失。請下載備份另存；重建系統時也需要重新部署程式與設定。</p>
      {renderResult('backups')}
    </section>}

    {page === 'settings' && <section className="local-panel">
      <form onSubmit={saveSettings}><h2>連線與系統設定</h2><div className="settings-grid"><label className="field-label">本機專案目錄<input value={config.repoDir} onChange={(event) => setConfig({ ...config, repoDir: event.target.value })} /></label><label className="field-label">Ubuntu 主機<input value={config.ubuntuHost} onChange={(event) => setConfig({ ...config, ubuntuHost: event.target.value })} placeholder="例如：192.168.1.86" required /></label><label className="field-label">SSH 使用者<input value={config.ubuntuUser} onChange={(event) => setConfig({ ...config, ubuntuUser: event.target.value })} placeholder="例如：cnhcar-deploy" required /></label><label className="field-label">SSH Port<input type="number" min="1" max="65535" value={config.ubuntuPort} onChange={(event) => setConfig({ ...config, ubuntuPort: event.target.value })} /></label><label className="field-label">SSH 私鑰路徑（留空使用 ssh-agent）<input value={config.sshKeyPath} onChange={(event) => setConfig({ ...config, sshKeyPath: event.target.value })} placeholder="C:\\Users\\…\\.ssh\\cnhcar_deploy" /></label><label className="field-label">系統網址<input value={config.appUrl} onChange={(event) => setConfig({ ...config, appUrl: event.target.value })} placeholder="例如：http://192.168.1.86" required /></label><label className="field-label">系統 Port<input type="number" min="80" max="65535" value={config.appPort} onChange={(event) => setConfig({ ...config, appPort: event.target.value })} /></label><label className="field-label">其他允許網址（逗號分隔）<input value={config.additionalOrigins} onChange={(event) => setConfig({ ...config, additionalOrigins: event.target.value })} placeholder="選填，例如：http://175.183.34.91" /></label></div><div className="button-row"><button className="primary" disabled={busy} type="submit">儲存設定</button><button disabled={busy} type="button" onClick={updateNetwork}>更新主系統網路設定</button></div></form>
      <p className="help">請先在 Ubuntu 安裝受限 SSH 命令閘道，並在 Windows 信任 Ubuntu SSH 主機指紋。管理中心不會上傳私鑰。</p>
      <section className="agent-panel"><div><h3>SSH Agent</h3><p className="help">只在 SSH 需要私鑰密碼時手動啟動。會開啟 PowerShell 視窗供你輸入密碼，不會在 Windows 開機時自動啟動，也不會變更上方的私鑰路徑。</p>{agentStatus && <p className="agent-status">服務：{agentStatus.service} · 已載入金鑰：{agentStatus.identities ?? 0} 把{agentStatus.keyConfigured ? '' : ' · 尚未設定私鑰路徑'}</p>}</div><div className="button-row"><button type="button" disabled={busy} onClick={() => checkSshAgent().then(() => setResult('settings', { kind: 'success', message: '已更新 SSH Agent 狀態。' })).catch((failure) => setResult('settings', { kind: 'error', message: failure.message }))}>檢查 Agent</button><button type="button" className="primary" disabled={busy || (agentStatus && !agentStatus.keyConfigured)} onClick={() => startSshAgent('settings')}>啟動 Agent 並載入私鑰</button></div></section>
      {renderResult('settings')}
    </section>}
  </main>;
}

createRoot(document.getElementById('root')).render(<LocalManager />);
