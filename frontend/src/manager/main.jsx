import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './manager.css';

const api = async (path, options = {}) => {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
    ...options,
  });
  const body = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    const failure = new Error(body?.error || `要求失敗（HTTP ${response.status}）`);
    failure.status = response.status;
    throw failure;
  }
  return body;
};

function Manager() {
  const [state, setState] = useState(null);
  const [user, setUser] = useState(null);
  const [dashboard, setDashboard] = useState(null);
  const [tags, setTags] = useState([]);
  const [backups, setBackups] = useState([]);
  const [logs, setLogs] = useState('');
  const [service, setService] = useState('api');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState(null);
  const [selectedTag, setSelectedTag] = useState('');
  const [releaseVersion, setReleaseVersion] = useState('');
  const [releaseSource, setReleaseSource] = useState(null);
  const [login, setLogin] = useState({ username: '', password: '' });
  const [setupCode, setSetupCode] = useState('');
  const [setup, setSetup] = useState({ repositoryUrl: '', appPort: '80', appUrl: '', additionalOrigins: '', tag: '', username: '', email: '', password: '', passwordConfirm: '' });
  const [repositoryUrl, setRepositoryUrl] = useState('');
  const [networkSettings, setNetworkSettings] = useState({ appUrl: '', appPort: '80', additionalOrigins: '' });

  const refreshState = useCallback(async () => {
    const next = await api('/api/state');
    setState(next);
    setSetup((current) => ({
      ...current,
      repositoryUrl: current.repositoryUrl || next.repositoryUrl || '',
      appUrl: current.appUrl || next.appUrl || next.suggestedAppUrl || '',
      appPort: String(next.appPort || current.appPort || '80'),
      additionalOrigins: current.additionalOrigins || (next.appOrigins || []).filter((origin) => origin !== (next.appUrl || '')).join(', '),
    }));
    return next;
  }, []);

  const refreshDashboard = useCallback(async () => {
    const [status, backupResult, current] = await Promise.all([
      api('/api/status'), api('/api/backups'), api('/api/me'),
    ]);
    setDashboard(status);
    setBackups(backupResult.backups || []);
    setUser(current.user);
    setRepositoryUrl(current.repositoryUrl || '');
    setState((previous) => previous ? { ...previous, appUrl: current.appUrl || previous.appUrl, appPort: current.appPort || previous.appPort, appOrigins: current.appOrigins || previous.appOrigins } : previous);
    const appOrigins = current.appOrigins || (current.appUrl ? [current.appUrl] : []);
    setNetworkSettings({
      appUrl: current.appUrl || '',
      appPort: String(current.appPort || 80),
      additionalOrigins: appOrigins.filter((origin) => origin !== current.appUrl).join(', '),
    });
    if (current.releaseTag) setSelectedTag(current.releaseTag);
  }, []);

  useEffect(() => {
    refreshState().then(async (current) => {
      if (current.setupComplete) {
        try { await refreshDashboard(); } catch { /* Show the login screen when the session is absent. */ }
      }
    }).catch((failure) => setError(failure.message));
  }, [refreshState, refreshDashboard]);

  const pollJob = async (jobId, token = '') => {
    setBusy(true);
    setJob({ status: 'running', output: '工作已排入，正在執行…' });
    try {
      for (;;) {
        const suffix = token ? `?activationCode=${encodeURIComponent(token)}` : '';
        const result = await api(`/api/jobs/${encodeURIComponent(jobId)}${suffix}`);
        setJob(result.job);
        if (result.job.status !== 'running') {
          if (result.job.status !== 'succeeded') throw new Error(result.job.error || '作業失敗，請查看執行記錄。');
          return result.job;
        }
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (label, fn) => {
    setBusy(true); setError(''); setMessage(''); setJob({ status: 'running', output: `${label}…` });
    try {
      const result = await fn();
      if (result?.jobId) await pollJob(result.jobId);
      setMessage(`${label}完成。`);
      await refreshDashboard();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };

  const loadSetupTags = async () => {
    setError('');
    try {
      const result = await api('/api/setup/tags', { method: 'POST', body: JSON.stringify({ activationCode: setupCode }) });
      setTags(result.tags || []);
      if (result.tags?.[0]) setSetup((current) => ({ ...current, tag: current.tag || result.tags[0] }));
      setMessage('已載入 GitHub 版本標籤。');
    } catch (failure) { setError(failure.message); }
  };

  const submitSetup = async (event) => {
    event.preventDefault(); setError(''); setMessage('');
    if (setup.password !== setup.passwordConfirm) { setError('兩次輸入的密碼不一致。'); return; }
    setBusy(true);
    try {
      const result = await api('/api/setup', { method: 'POST', body: JSON.stringify({ activationCode: setupCode, ...setup }) });
      await pollJob(result.jobId, setupCode);
      await refreshState();
      await api('/api/login', { method: 'POST', body: JSON.stringify({ username: setup.username, password: setup.password }) });
      await refreshDashboard();
      setSetupCode('');
      setSetup((current) => ({ ...current, password: '', passwordConfirm: '' }));
      setMessage('首次部署完成，管理員帳號已建立。');
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };

  const submitLogin = async (event) => {
    event.preventDefault(); setError(''); setBusy(true);
    try {
      await api('/api/login', { method: 'POST', body: JSON.stringify(login) });
      await refreshDashboard();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };

  const loadLogs = async (nextService = service) => {
    try { const result = await api(`/api/logs?service=${encodeURIComponent(nextService)}`); setLogs(result.logs || '目前沒有記錄。'); }
    catch (failure) { setError(failure.message); }
  };

  const loadReleaseSource = async () => {
    try { setReleaseSource(await api('/api/releases/source')); }
    catch (failure) { setError(failure.message); }
  };

  const publishRelease = async () => {
    const version = releaseVersion.trim();
    if (!version || !window.confirm(`??? ${version} ??? GitHub main ?????????`)) return;
    await runAction('????', async () => {
      const result = await api('/api/releases', { method: 'POST', body: JSON.stringify({ version }) });
      await pollJob(result.jobId);
      const refreshed = await api('/api/tags');
      setTags(refreshed.tags || []);
      setSelectedTag(result.version);
      setReleaseVersion('');
      await loadReleaseSource();
      return null;
    });
  };

  const deploy = async () => {
    if (!selectedTag || !window.confirm(`確定部署版本 ${selectedTag}？更新前會先建立資料庫備份。`)) return;
    await runAction('更新系統', () => api('/api/deploy', { method: 'POST', body: JSON.stringify({ tag: selectedTag }) }));
  };

  const updateManager = async () => {
    if (!window.confirm('要從 GitHub main 更新部署管理中心嗎？管理中心會短暫重新啟動，頁面將自動等待重新連線。')) return;
    setBusy(true); setError(''); setMessage(''); setJob({ status: 'running', output: '正在準備管理中心更新…' });
    try {
      const { jobId } = await api('/api/manager/update', { method: 'POST', body: '{}' });
      let completed = false;
      for (let attempt = 0; attempt < 180; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        let result;
        try { result = await api(`/api/manager-update/${encodeURIComponent(jobId)}`); }
        catch (failure) {
          if (failure.status && failure.status !== 502 && failure.status !== 503) throw failure;
          setJob((current) => current?.status === 'running' ? { ...current, message: '管理中心正在重新啟動，稍候自動重新連線。' } : current);
          continue;
        }
        setJob(result.job);
        if (result.job.status === 'failed') throw new Error(result.job.error || '管理中心更新失敗，請查看作業記錄。');
        if (result.job.status === 'succeeded') { completed = true; break; }
      }
      if (!completed) throw new Error('管理中心更新後尚未恢復連線；更新狀態已保存在主機，請稍後重新整理頁面。');
      setMessage('部署管理中心已更新。');
      await refreshState();
      await refreshDashboard();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };

  const saveNetworkSettings = async (event) => {
    event.preventDefault();
    await runAction('更新網站連線設定', () => api('/api/settings/network', { method: 'PUT', body: JSON.stringify(networkSettings) }));
    try { await refreshState(); } catch (failure) { setError(failure.message); }
  };

  const createBackup = async () => runAction('建立資料庫備份', () => api('/api/backups', { method: 'POST', body: '{}' }));
  const restoreBackup = async (filename) => {
    if (!window.confirm(`此操作會以 ${filename} 覆蓋目前資料庫，確定繼續？`)) return;
    const confirmation = window.prompt('請輸入 RESTORE 確認復原');
    if (confirmation !== 'RESTORE') return;
    await runAction('復原資料庫', () => api('/api/restore', { method: 'POST', body: JSON.stringify({ filename, confirmation }) }));
  };

  const setupScreen = !state?.setupComplete;
  if (state === null) return <main className="manager-shell"><div className="loading-card">載入管理中心…</div></main>;

  return (
    <main className="manager-shell">
      <header className="manager-header">
        <div className="brand-mark">C</div>
        <div><p className="eyebrow">CNHCAR CONTROL CENTER</p><h1>部署管理中心</h1></div>
        {user && <div className="user-box"><span>{user.username}</span><button className="quiet-button" onClick={async () => { await api('/api/logout', { method: 'POST', body: '{}' }); setUser(null); }}>登出</button></div>}
      </header>

      {(message || error) && <div className={`notice ${error ? 'notice-error' : 'notice-success'}`} role="status">{error || message}</div>}

      {setupScreen ? (
        <section className="setup-layout">
          <div className="intro-card"><p className="eyebrow">FIRST-TIME SETUP</p><h2>從瀏覽器完成首次部署</h2><p>輸入初始化指令顯示的一次性啟用碼，再選擇 GitHub 版本並建立系統管理員帳號。</p><div className="url-chip">管理中心：{state.managerUrl}</div></div>
          <form className="panel setup-form" onSubmit={submitSetup}>
            <h2>主機與管理員設定</h2>
            <label>一次性啟用碼<input required autoComplete="one-time-code" value={setupCode} onChange={(event) => setSetupCode(event.target.value)} /></label>
            <div className="inline-action"><button className="secondary-button" type="button" disabled={!setupCode || busy} onClick={loadSetupTags}>讀取 GitHub 版本</button><span>{tags.length ? `已載入 ${tags.length} 個版本` : ''}</span></div>
            <label>GitHub SSH repository<input required value={setup.repositoryUrl} onChange={(event) => setSetup((current) => ({ ...current, repositoryUrl: event.target.value }))} placeholder="git@github.com:OWNER/REPOSITORY.git" /></label>
            <div className="two-column"><label>系統 HTTP 連接埠<input required type="number" min="80" max="65535" value={setup.appPort} onChange={(event) => setSetup((current) => ({ ...current, appPort: event.target.value }))} /></label><label>部署版本<select required value={setup.tag} onChange={(event) => setSetup((current) => ({ ...current, tag: event.target.value }))}><option value="">請先讀取版本</option>{tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}</select></label></div>
            <label>主要使用者連線網址<input required value={setup.appUrl} onChange={(event) => setSetup((current) => ({ ...current, appUrl: event.target.value }))} placeholder="http://175.183.34.91" /></label>
            <label>其他允許網址（選填，以逗號分隔）<input value={setup.additionalOrigins} onChange={(event) => setSetup((current) => ({ ...current, additionalOrigins: event.target.value }))} placeholder="http://192.168.1.86" /></label>
            <hr />
            <h3>建立第一位系統管理員</h3>
            <div className="two-column"><label>帳號<input required autoComplete="username" value={setup.username} onChange={(event) => setSetup((current) => ({ ...current, username: event.target.value }))} /></label><label>電子郵件<input required type="email" value={setup.email} onChange={(event) => setSetup((current) => ({ ...current, email: event.target.value }))} /></label></div>
            <div className="two-column"><label>密碼（至少 8 個字元）<input required type="password" minLength="8" maxLength="128" autoComplete="new-password" value={setup.password} onChange={(event) => setSetup((current) => ({ ...current, password: event.target.value }))} /></label><label>再次輸入密碼<input required type="password" minLength="8" maxLength="128" autoComplete="new-password" value={setup.passwordConfirm} onChange={(event) => setSetup((current) => ({ ...current, passwordConfirm: event.target.value }))} /></label></div>
            <button className="primary-button full-button" disabled={busy || !tags.length}>{busy ? '正在部署…' : '建立系統並啟用管理中心'}</button>
            <JobPanel job={job} />
          </form>
        </section>
      ) : !user ? (
        <section className="login-layout"><div className="intro-card"><p className="eyebrow">SYSTEM ADMINISTRATOR</p><h2>管理系統部署與維運</h2><p>請使用公務車系統中具有系統管理員角色的帳號登入。</p><div className="url-chip">主系統：{state.appUrl}</div></div><form className="panel login-form" onSubmit={submitLogin}><h2>系統管理員登入</h2><label>帳號<input required autoComplete="username" value={login.username} onChange={(event) => setLogin((current) => ({ ...current, username: event.target.value }))} /></label><label>密碼<input required type="password" autoComplete="current-password" value={login.password} onChange={(event) => setLogin((current) => ({ ...current, password: event.target.value }))} /></label><button className="primary-button full-button" disabled={busy}>{busy ? '登入中…' : '登入管理中心'}</button></form></section>
      ) : (
        <>
          <section className="status-grid">
            <article className="status-card"><span>目前版本</span><strong>{dashboard?.releaseTag || '讀取中'}</strong></article>
            <article className="status-card"><span>系統健康</span><strong className={dashboard?.healthy ? 'good' : 'bad'}>{dashboard?.healthy ? '正常' : '異常'}</strong></article>
            <article className="status-card"><span>主系統網址</span><strong className="url-value">{state.appUrl}</strong><a href={state.appUrl} target="_blank" rel="noreferrer">開啟主系統 ↗</a></article>
            <article className="status-card"><span>容器</span><strong>{dashboard?.services?.filter((item) => item.state === 'running').length || 0} / {dashboard?.services?.length || 0} 運作中</strong></article>
          </section>

          <div className="dashboard-grid">
            <section className="panel deploy-panel"><div className="panel-heading"><div><p className="eyebrow">RELEASE MANAGEMENT</p><h2>版本部署</h2></div><div className="button-row"><button className="secondary-button" disabled={busy} onClick={updateManager}>更新管理中心</button><button className="quiet-button" disabled={busy} onClick={() => runAction('重新整理狀態', async () => { await refreshDashboard(); return null; })}>重新整理</button></div></div>
              <p className="muted">更新管理中心會從 GitHub main 取得程式並短暫重新啟動；完成後本頁會自動重新連線。</p>
              <p className="muted">GitHub repository：<code>{repositoryUrl || state.repositoryUrl}</code></p>
              <div className="release-workflow">
                <h3>發布部署版本</h3>
                <p className="muted">先在本機整理工作樹、建立 Git commit，並將 main 推送至 GitHub。管理中心接著會從 GitHub main 最新提交建立版本標籤並推送；發布後即可在下方選擇版本部署。</p>
                <div className="button-row"><button className="secondary-button" disabled={busy} onClick={loadReleaseSource}>查看 GitHub main 最新提交</button>{releaseSource && <span className="muted">{releaseSource.commit.slice(0, 12)} · {releaseSource.subject}</span>}</div>
                <div className="release-publish-row"><label>版本號<input value={releaseVersion} onChange={(event) => setReleaseVersion(event.target.value)} placeholder="V1.0.7" pattern="[vV][0-9]+\.[0-9]+\.[0-9]+" /></label><button className="secondary-button" disabled={busy || !releaseVersion} onClick={publishRelease}>發布至 GitHub</button></div>
              </div>

              <label>選擇要部署的版本<select value={selectedTag} onChange={(event) => setSelectedTag(event.target.value)}><option value="">選擇版本標籤</option>{tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}</select></label>
              <div className="button-row"><button className="secondary-button" disabled={busy} onClick={async () => { try { const result = await api('/api/tags'); setTags(result.tags); if (result.tags?.[0]) setSelectedTag(result.tags[0]); } catch (failure) { setError(failure.message); } }}>重新讀取版本</button><button className="primary-button" disabled={busy || !selectedTag} onClick={deploy}>備份並更新</button></div>
              <div className="service-list"><h3>服務狀態</h3>{(dashboard?.services || []).map((item) => <div className="service-row" key={item.name}><span className={`state-dot ${item.state === 'running' ? 'online' : ''}`} /><strong>{serviceLabels[item.name] || item.name}</strong><span>{item.status || item.state}</span></div>)}</div>
              <div className="button-row service-actions"><button className="secondary-button" disabled={busy} onClick={() => runAction('啟動服務', () => api('/api/services/start', { method: 'POST', body: '{}' }))}>啟動</button><button className="secondary-button" disabled={busy} onClick={() => runAction('重新啟動服務', () => api('/api/services/restart', { method: 'POST', body: '{}' }))}>重新啟動</button><button className="danger-button" disabled={busy} onClick={() => { if (window.confirm('確定停止主系統服務？管理中心會保持運作。')) runAction('停止服務', () => api('/api/services/stop', { method: 'POST', body: '{}' })); }}>停止</button></div>
            </section>

            <section className="panel backup-panel"><div className="panel-heading"><div><p className="eyebrow">DATABASE SAFETY</p><h2>資料庫備份</h2></div><button className="primary-button" disabled={busy} onClick={createBackup}>立即備份</button></div><p className="muted">備份存放於主機，保留最近 7 份。更新前會自動建立備份。</p>
              <div className="backup-list">{backups.length ? backups.map((backup) => <div className="backup-row" key={backup.filename}><div><strong>{backup.filename}</strong><span>{backup.sizeLabel} · {backup.createdAt}</span></div><a className="text-link" href={`/api/backups/${encodeURIComponent(backup.filename)}/download`}>下載</a><button className="text-link restore-link" disabled={busy} onClick={() => restoreBackup(backup.filename)}>復原</button></div>) : <p className="empty-state">尚無資料庫備份。</p>}</div>
            </section>
          </div>

          <section className="panel logs-panel"><div className="panel-heading"><div><p className="eyebrow">SERVICE LOGS</p><h2>服務記錄</h2></div><div className="inline-action"><select value={service} onChange={(event) => { setService(event.target.value); loadLogs(event.target.value); }}><option value="api">API</option><option value="web">前端網站</option><option value="db">資料庫</option><option value="migrate">資料庫初始化</option></select><button className="secondary-button" onClick={() => loadLogs()}>重新載入</button></div></div><pre className="log-viewer">{logs || '按「重新載入」檢視最近服務記錄。'}</pre></section>
          <section className="panel settings-panel"><div className="panel-heading"><div><p className="eyebrow">NETWORK SETTINGS</p><h2>主系統網址與連接埠</h2></div></div><form className="settings-form" onSubmit={saveNetworkSettings}><label>主要使用者網址<input required value={networkSettings.appUrl} onChange={(event) => setNetworkSettings((current) => ({ ...current, appUrl: event.target.value }))} placeholder="http://175.183.34.91" /></label><label>主機連接埠<input required type="number" min="80" max="65535" value={networkSettings.appPort} onChange={(event) => setNetworkSettings((current) => ({ ...current, appPort: event.target.value }))} /></label><label>其他允許網址（逗號分隔）<input value={networkSettings.additionalOrigins} onChange={(event) => setNetworkSettings((current) => ({ ...current, additionalOrigins: event.target.value }))} placeholder="http://192.168.1.86" /></label><button className="secondary-button" disabled={busy}>套用連線設定</button></form><p className="muted">要使用公網 IP 不顯示連接埠，主機連接埠設為 80；路由器須將外部 80 轉送到此 Ubuntu 主機的 80。變更後 API 和網站容器會重建。</p></section>
          <section className="panel settings-panel"><div className="panel-heading"><div><p className="eyebrow">SOURCE SETTINGS</p><h2>GitHub 來源</h2></div></div><form className="settings-form" onSubmit={async (event) => { event.preventDefault(); try { await api('/api/settings/repository', { method: 'PUT', body: JSON.stringify({ repositoryUrl }) }); setMessage('GitHub 來源已更新。'); } catch (failure) { setError(failure.message); } }}><label>SSH repository<input required value={repositoryUrl} onChange={(event) => setRepositoryUrl(event.target.value)} /></label><button className="secondary-button">儲存來源</button></form><p className="muted">SSH 私鑰由主機保管，管理中心不會提供下載。</p></section>
          <JobPanel job={job} />
        </>
      )}
      <footer>cnhcar 部署管理中心 · 僅供授權區域網路使用</footer>
    </main>
  );
}

const serviceLabels = { db: 'PostgreSQL', migrate: '資料庫初始化', api: '後端 API', web: '前端網站' };

function JobPanel({ job }) {
  if (!job) return null;
  return <section className={`job-panel ${job.status === 'failed' ? 'job-failed' : ''}`}><div><strong>{job.status === 'running' ? '作業進行中' : job.status === 'succeeded' ? '作業完成' : job.status === 'failed' ? '作業失敗' : '部署進度'}</strong><span>{job.updatedAt || ''}</span></div><pre>{job.output || '等待執行記錄…'}</pre></section>;
}

createRoot(document.getElementById('root')).render(<Manager />);
