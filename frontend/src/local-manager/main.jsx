import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './local-manager.css';

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}) }, ...options });
  const body = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (!response.ok) throw new Error(body?.error || `操作失敗（HTTP ${response.status}）`);
  return body;
}

function LocalManager() {
  const [config, setConfig] = useState(null);
  const [git, setGit] = useState(null);
  const [tags, setTags] = useState([]);
  const [selected, setSelected] = useState([]);
  const [message, setMessage] = useState('');
  const [version, setVersion] = useState('');
  const [deployTag, setDeployTag] = useState('');
  const [output, setOutput] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [service, setService] = useState('api');
  const [backups, setBackups] = useState([]);
  const [diff, setDiff] = useState(null);

  async function loadAll() {
    const [settings, status] = await Promise.all([api('/api/local/config'), api('/api/git/status')]);
    setConfig(settings); setGit(status);
  }
  async function refreshGit() {
    const status = await api('/api/git/refresh', { method: 'POST', body: '{}' });
    setGit(status); setSelected([]);
  }
  async function loadTags() {
    await refreshGit();
    const result = await api('/api/releases'); setTags(result.tags || []);
    if (result.tags?.[0]) setDeployTag(result.tags[0]);
  }
  async function readGitHubVersions() {
    await act('讀取 GitHub 版本', async () => {
      await refreshGit();
      const result = await api('/api/releases');
      const availableTags = result.tags || [];
      setTags(availableTags);
      if (availableTags[0]) setDeployTag(availableTags[0]);
      return { output: `已從 GitHub 同步 ${availableTags.length} 個版本標籤。` };
    });
  }
  async function act(label, operation) {
    setBusy(true); setError(''); setOutput(`${label}中…`);
    try { const result = await operation(); setOutput(result?.output || label + '完成。'); await loadAll(); return result; }
    catch (failure) { setError(failure.message); setOutput(''); try { await loadAll(); } catch { /* Keep the original operation error visible. */ } }
    finally { setBusy(false); }
  }
  useEffect(() => { loadAll().then(loadTags).catch((failure) => setError(failure.message)); }, []);
  async function showDiff(file) {
    try { const result = await api(`/api/git/diff?file=${encodeURIComponent(file.path)}`); setDiff({ path: file.path, text: result.diff }); }
    catch (failure) { setError(failure.message); }
  }

  async function saveSettings(event) {
    event.preventDefault();
    await act('儲存設定', async () => { const result = await api('/api/local/config', { method: 'PUT', body: JSON.stringify(config) }); setConfig(result); return null; });
  }
  async function updateNetwork() {
    await act('更新主系統網路設定', async () => {
      const saved = await api('/api/local/config', { method: 'PUT', body: JSON.stringify(config) });
      setConfig(saved);
      return api('/api/ubuntu/network', { method: 'POST', body: '{}' });
    });
  }
  async function commitPush() {
    if (!selected.length || !message.trim()) { setError('請選擇要提交的檔案並輸入 commit 訊息。'); return; }
    if (!window.confirm(`Confirm committing these files and pushing main to GitHub?\n\n${selected.join('\n')}`)) return;
    await act('建立 commit 並推送', async () => {
      const result = await api('/api/git/commit-push', { method: 'POST', body: JSON.stringify({ files: selected, message }) });
      setMessage(''); setSelected([]); return { output: `已推送 ${result.shortCommit}：${result.message}` };
    });
  }
  async function pushExisting() {
    if (!window.confirm('本機 main 有尚未推送的 commit。確認推送現有 commit 至 GitHub？')) return;
    await act('推送現有 commit', async () => {
      const result = await api('/api/git/push', { method: 'POST', body: '{}' });
      return { output: `已推送 ${result.shortCommit} 至 GitHub main。` };
    });
  }
  async function publish() {
    if (!window.confirm(`確認將 ${version} 標記在 GitHub main，並發布版本標籤？`)) return;
    await act('發布版本', async () => {
      const result = await api('/api/releases/publish', { method: 'POST', body: JSON.stringify({ version }) });
      setVersion(''); await loadTags(); setDeployTag(result.version);
      return { output: `版本 ${result.version} 已發布，來源提交 ${result.shortCommit}。` };
    });
  }
  async function remoteAction(action, extra = {}) {
    return act(action, async () => {
      const result = await api('/api/ubuntu/action', { method: 'POST', body: JSON.stringify({ action, ...extra }) });
      if (action === 'backups') setBackups(result.output.split(/\r?\n/).filter(Boolean).map((line) => { const [filename, size, createdAt] = line.split('\t'); return { filename, size, createdAt }; }));
      return result;
    });
  }
  async function deploy() {
    if (!deployTag || !window.confirm(`確定備份並將 Ubuntu 更新至 ${deployTag}？`)) return;
    await act(`部署 ${deployTag}`, () => api('/api/ubuntu/deploy', { method: 'POST', body: JSON.stringify({ tag: deployTag }) }));
  }

  if (!config || !git) return <main className="local-shell"><section className="local-panel">正在載入本機工作目錄…{error && <p className="error">{error}</p>}</section></main>;
  return <main className="local-shell">
    <header className="local-header"><div><p className="eyebrow">WINDOWS · LOCAL DEVELOPMENT / RELEASE</p><h1>CNHCAR 本機發布管理中心</h1><p>先在本機完成修改和測試，再提交至 GitHub；Ubuntu 僅負責執行選定版本。</p></div><button disabled={busy} onClick={() => act('重新整理', async () => { await loadAll(); await loadTags(); return null; })}>重新整理</button></header>
    {(error || output) && <div className={error ? 'local-alert error' : 'local-alert'}>{error || output}</div>}
    <section className="local-panel"><div className="section-title"><div><p className="eyebrow">STEP 1 · LOCAL WORKTREE</p><h2>整理工作樹、提交並推送 main</h2></div><button disabled={busy} onClick={() => refreshGit().catch((failure) => setError(failure.message))}>重新檢查</button></div>
      <div className="repo-meta"><span>專案：<code>{git.repoDir}</code></span><span>分支：<strong>{git.branch}</strong></span><span>目前提交：<code>{git.head}</code></span><span>相對 GitHub main：領先 {git.ahead}、落後 {git.behind}</span></div>
      {git.branch !== 'main' && <p className="warning">目前不是 main 分支；請先在本機切換至 main，系統不會自動切換。</p>}
      <div className="file-list">{git.files.length ? git.files.map((file) => <div className="file-item" key={file.path}><input type="checkbox" disabled={file.blocked || busy} checked={selected.includes(file.path)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, file.path] : current.filter((item) => item !== file.path))} /><span className="file-code">{file.code}</span><span className="file-path">{file.path}</span><button type="button" disabled={file.blocked || busy} onClick={() => showDiff(file)}>查看差異</button>{file.blocked && <b>禁止提交憑證檔</b>}</div>) : <p className="empty">工作樹乾淨。修改並測試功能後，回到此處檢查。</p>}</div>
      {diff && <div className="diff-view"><div><strong>{diff.path}</strong><button onClick={() => setDiff(null)}>關閉</button></div><pre>{diff.text || '沒有文字差異。'}</pre></div>}
      <label className="field-label">Commit 訊息<input value={message} onChange={(event) => setMessage(event.target.value)} placeholder="描述這次修改" maxLength={160} /></label>
      <button className="primary" disabled={busy || !selected.length || git.branch !== 'main'} onClick={commitPush}>確認檔案並推送 main 至 GitHub</button>
      {!git.files.length && git.ahead > 0 && <button disabled={busy || git.branch !== 'main'} onClick={pushExisting}>推送本機尚未發布的 commit</button>}
    </section>
    <section className="local-panel"><div className="section-title"><div><p className="eyebrow">STEP 2 · PUBLISH VERSION</p><h2>建立 GitHub 版本標籤</h2></div><button disabled={busy} onClick={readGitHubVersions}>{busy ? '讀取中…' : '讀取 GitHub 版本'}</button></div>
      <p className="help">只有本機 main 與 GitHub main 完全同步、工作樹乾淨時才能發布。輸入 V1.0.8 會建立不可覆寫的 v1.0.8 標籤。</p>
      <div className="publish-row"><label className="field-label">新版本號<input value={version} onChange={(event) => setVersion(event.target.value)} placeholder="V1.0.8" pattern="[vV][0-9]+\.[0-9]+\.[0-9]+" /></label><button disabled={busy || !version} onClick={publish}>建立並推送版本標籤</button></div>
    </section>
    <section className="local-panel"><div className="section-title"><div><p className="eyebrow">STEP 3 · UBUNTU DEPLOYMENT</p><h2>選擇 GitHub 版本並部署至 Ubuntu</h2></div><button disabled={busy} onClick={() => loadTags().catch((failure) => setError(failure.message))}>重新讀取</button></div>
      <div className="publish-row"><label className="field-label">部署版本<select value={deployTag} onChange={(event) => setDeployTag(event.target.value)}><option value="">請選擇版本</option>{tags.map((tag) => <option key={tag}>{tag}</option>)}</select></label><button className="primary" disabled={busy || !deployTag} onClick={deploy}>備份並部署</button></div>
    </section>
    <section className="local-panel"><div className="section-title"><div><p className="eyebrow">REMOTE OPERATIONS</p><h2>Ubuntu 維護</h2></div><div className="button-row"><button disabled={busy} onClick={() => remoteAction('status')}>服務狀態</button><button disabled={busy} onClick={() => remoteAction('backup')}>建立備份</button><button disabled={busy} onClick={() => remoteAction('start')}>啟動</button><button disabled={busy} onClick={() => remoteAction('restart')}>重新啟動</button><button disabled={busy} onClick={() => window.confirm('確定停止 Ubuntu 上的系統服務？') && remoteAction('stop')}>停止</button></div></div>
      <div className="inline-controls"><select value={service} onChange={(event) => setService(event.target.value)}><option value="api">API</option><option value="web">Web</option><option value="db">資料庫</option><option value="migrate">資料庫遷移</option></select><button disabled={busy} onClick={() => remoteAction('logs', { service })}>讀取日誌</button><button disabled={busy} onClick={() => remoteAction('backups')}>列出備份</button></div>
      {backups.map((backup) => <div className="backup-row" key={backup.filename}><span>{backup.filename} · {backup.createdAt}</span><a href={`/api/ubuntu/backups/${encodeURIComponent(backup.filename)}/download`}>下載</a><button disabled={busy} onClick={() => window.confirm(`確定還原 ${backup.filename}？此操作會覆蓋目前資料。`) && window.prompt('請輸入 RESTORE 確認') === 'RESTORE' && remoteAction('restore', { filename: backup.filename, confirmation: 'RESTORE' })}>還原</button></div>)}
      <h3>連線與主系統設定</h3><div className="settings-grid"><label className="field-label">本機專案目錄<input value={config.repoDir} onChange={(event) => setConfig({ ...config, repoDir: event.target.value })} /></label><label className="field-label">Ubuntu 主機<input value={config.ubuntuHost} onChange={(event) => setConfig({ ...config, ubuntuHost: event.target.value })} placeholder="範例（請自行輸入）：192.168.1.86" required /></label><label className="field-label">SSH 使用者<input value={config.ubuntuUser} onChange={(event) => setConfig({ ...config, ubuntuUser: event.target.value })} placeholder="範例（請自行輸入）：cnhcar-deploy" required /></label><label className="field-label">SSH Port<input type="number" min="1" max="65535" value={config.ubuntuPort} onChange={(event) => setConfig({ ...config, ubuntuPort: event.target.value })} /></label><label className="field-label">SSH 私鑰路徑（留空使用 ssh-agent）<input value={config.sshKeyPath} onChange={(event) => setConfig({ ...config, sshKeyPath: event.target.value })} placeholder="C:\\Users\\...\\.ssh\\cnhcar_deploy" /></label><label className="field-label">系統網址<input value={config.appUrl} onChange={(event) => setConfig({ ...config, appUrl: event.target.value })} placeholder="範例（請自行輸入）：http://192.168.1.86" required /></label><label className="field-label">系統 Port<input type="number" min="80" max="65535" value={config.appPort} onChange={(event) => setConfig({ ...config, appPort: event.target.value })} /></label><label className="field-label">其他允許網址（逗號分隔）<input value={config.additionalOrigins} onChange={(event) => setConfig({ ...config, additionalOrigins: event.target.value })} placeholder="選填範例（請自行輸入）：http://175.183.34.91" /></label></div>
      <div className="button-row"><button disabled={busy} onClick={saveSettings}>儲存設定</button><button disabled={busy} onClick={updateNetwork}>更新主系統網路設定</button></div><p className="help">請先在 Ubuntu 安裝受限 SSH 命令閘道，並在 Windows 信任 Ubuntu SSH 主機指紋。管理中心不會上傳私鑰。</p>
    </section>
  </main>;
}

createRoot(document.getElementById('root')).render(<LocalManager />);
