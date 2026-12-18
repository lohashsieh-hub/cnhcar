import { Fragment, useEffect, useState } from 'react';
import { AlertTriangle, Archive, Check, CircleAlert, Database, Download, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';

async function request(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : {},
    ...options,
  });
  const result = response.headers.get('content-type')?.includes('application/json')
    ? await response.json()
    : {};
  if (!response.ok) throw new Error(result.message || `操作失敗（${response.status}）。`);
  return result;
}

function formatSize(bytes) {
  if (!bytes) return '大小未知';
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatBackupTime(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const date = new Date(text);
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

function BackupList({ backups, kind, busy, onDelete }) {
  const [page, setPage] = useState(1);
  const pageSize = 8;
  const pageCount = Math.max(1, Math.ceil(backups.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const visible = backups.slice((safePage - 1) * pageSize, safePage * pageSize);
  const visiblePages = pageCount <= 7
    ? Array.from({ length: pageCount }, (_, index) => index + 1)
    : [...new Set([1, safePage - 1, safePage, safePage + 1, pageCount].filter((number) => number >= 1 && number <= pageCount))];
  if (!backups.length) return <p className="backup-empty">目前沒有備份。</p>;
  return <div className="system-backup-list">
    {visible.map((backup) => (
      <div className="system-backup-item" key={backup.filename}>
        <div className="system-backup-copy">
          <strong>{formatBackupTime(backup.createdAt) || backup.filename}</strong>
          <span>{backup.filename} · {formatSize(backup.size)}</span>
        </div>
        <div className="system-backup-actions">
          <a className="button-link" href={`/api/admin/backups/${encodeURIComponent(backup.filename)}/download`} download>
            <Download size={14} />下載
          </a>
          <button type="button" className="system-backup-delete" disabled={busy} onClick={() => onDelete(backup, kind)}>
            <Trash2 size={14} />刪除
          </button>
        </div>
      </div>
    ))}
    {pageCount > 1 && <nav className="pagination-bar" aria-label={`${kind === 'system' ? '系統' : '資料庫'}備份清單分頁`}>
      <span>共 {backups.length} 筆 · 第 {safePage} / {pageCount} 頁</span>
      <div>
        <button type="button" className="trip-action-button" onClick={() => setPage(1)} disabled={safePage <= 1}>第一頁</button>
        <button type="button" className="trip-action-button" onClick={() => setPage(safePage - 1)} disabled={safePage <= 1}>上一頁</button>
        {visiblePages.map((number, index) => <Fragment key={number}>{index > 0 && number - visiblePages[index - 1] > 1 && <span aria-hidden="true">…</span>}<button type="button" className={`pagination-number ${number === safePage ? 'selected' : ''}`} onClick={() => setPage(number)}>{number}</button></Fragment>)}
        <button type="button" className="trip-action-button" onClick={() => setPage(safePage + 1)} disabled={safePage >= pageCount}>下一頁</button>
        <button type="button" className="trip-action-button" onClick={() => setPage(pageCount)} disabled={safePage >= pageCount}>最後頁</button>
      </div>
    </nav>}
  </div>;
}

export default function SystemAdminBackups({ section = 'all' }) {
  const [backups, setBackups] = useState({ database: [], system: [] });
  const [operations, setOperations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ error: '', success: '' });
  const [systemPassphrase, setSystemPassphrase] = useState('');
  const [systemPassphraseConfirm, setSystemPassphraseConfirm] = useState('');
  const [restoreSystemFile, setRestoreSystemFile] = useState('');
  const [restoreSystemPassphrase, setRestoreSystemPassphrase] = useState('');
  const [restoreSystemConfirmation, setRestoreSystemConfirmation] = useState('');
  const [restoreDatabaseFile, setRestoreDatabaseFile] = useState('');
  const [restoreDatabaseConfirmation, setRestoreDatabaseConfirmation] = useState('');

  async function loadData() {
    const [backupResult, operationResult] = await Promise.all([
      request('/api/admin/backups'),
      request('/api/admin/operations'),
    ]);
    setBackups(backupResult);
    setOperations(operationResult.entries || []);
    setRestoreSystemFile((current) => backupResult.system.some((item) => item.filename === current)
      ? current : backupResult.system[0]?.filename || '');
    setRestoreDatabaseFile((current) => backupResult.database.some((item) => item.filename === current)
      ? current : backupResult.database[0]?.filename || '');
  }

  useEffect(() => {
    loadData().catch((failure) => setMessage({ error: failure.message, success: '' })).finally(() => setLoading(false));
  }, []);

  async function runAction(action, successMessage) {
    setBusy(true);
    setMessage({ error: '', success: '' });
    try {
      await action();
      await loadData();
      setMessage({ error: '', success: successMessage });
      return true;
    } catch (failure) {
      setMessage({ error: failure.message || '操作失敗。', success: '' });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function createDatabaseBackup() {
    await runAction(
      () => request('/api/admin/backups/database', { method: 'POST', body: JSON.stringify({}) }),
      '資料庫備份已建立。',
    );
  }

  async function createSystemBackup(event) {
    event.preventDefault();
    if (systemPassphrase !== systemPassphraseConfirm) {
      setMessage({ error: '兩次輸入的備份密碼不相同。', success: '' });
      return;
    }
    const done = await runAction(
      () => request('/api/admin/backups/system', {
        method: 'POST',
        body: JSON.stringify({ passphrase: systemPassphrase }),
      }),
      '系統備份已建立。請妥善保管密碼，忘記密碼將無法還原。',
    );
    if (done) {
      setSystemPassphrase('');
      setSystemPassphraseConfirm('');
    }
  }

  async function restoreDatabase(event) {
    event.preventDefault();
    if (!restoreDatabaseFile || restoreDatabaseConfirmation !== '還原資料庫') return;
    if (!window.confirm(`確定將資料庫還原至 ${restoreDatabaseFile}？目前資料會先自動備份。`)) return;
    setBusy(true);
    setMessage({ error: '', success: '' });
    try {
      await request('/api/admin/backups/database/restore', {
        method: 'POST',
        body: JSON.stringify({ filename: restoreDatabaseFile, confirmation: restoreDatabaseConfirmation }),
      });
      setMessage({ error: '', success: '資料庫還原已開始。服務會短暫重新啟動，稍後請重新登入並查看操作紀錄。' });
      setRestoreDatabaseConfirmation('');
    } catch (failure) {
      setMessage({ error: failure.message || '資料庫還原失敗。', success: '' });
    } finally { setBusy(false); }
  }

  async function restoreSystem(event) {
    event.preventDefault();
    if (!restoreSystemFile || restoreSystemConfirmation !== '還原系統') return;
    if (!window.confirm(`確定還原系統備份 ${restoreSystemFile}？操作前會自動保存目前系統。`)) return;
    setBusy(true);
    setMessage({ error: '', success: '' });
    try {
      await request('/api/admin/backups/system/restore', {
        method: 'POST',
        body: JSON.stringify({
          filename: restoreSystemFile,
          passphrase: restoreSystemPassphrase,
          confirmation: restoreSystemConfirmation,
        }),
      });
      setMessage({ error: '', success: '系統還原已開始。服務會短暫重新啟動，稍後請重新登入並查看操作紀錄。' });
      setRestoreSystemPassphrase('');
      setRestoreSystemConfirmation('');
    } catch (failure) {
      setMessage({ error: failure.message || '系統還原失敗。', success: '' });
    } finally { setBusy(false); }
  }

  async function deleteBackup(backup, kind) {
    if (!window.confirm(`確定刪除 ${backup.filename}？刪除後無法復原。`)) return;
    await runAction(
      () => request(`/api/admin/backups/${encodeURIComponent(backup.filename)}`, { method: 'DELETE' }),
      `${kind === 'system' ? '系統' : '資料庫'}備份已刪除。`,
    );
  }

  if (loading) return <section className="system-admin-backups"><div className="content-panel">正在讀取備份清單…</div></section>;

  return <div className="system-admin-backups">
    {message.error && <div className="form-error" role="alert"><CircleAlert size={16} />{message.error}</div>}
    {message.success && <div className="success-bar" role="status"><Check size={16} />{message.success}</div>}

    {['all', 'functions', 'create', 'restore'].includes(section) && <>
    {['all', 'functions', 'create'].includes(section) && <>
    <section className="content-panel system-admin-backup-panel">
      <div className="panel-heading">
        <div><p className="panel-kicker">SYSTEM BACKUP</p><h2>系統備份</h2><p>保存本套系統的程式版本與設定，不包含資料庫。備份檔會加密；還原時需輸入建立備份時的密碼。</p></div>
        <span className="panel-icon"><Archive size={18} /></span>
      </div>
      <form className="system-backup-form" onSubmit={createSystemBackup}>
        <label className="form-field"><span className="field-label">備份密碼（至少 8 個字元）</span><input className="form-control" type="password" autoComplete="new-password" minLength="8" maxLength="256" value={systemPassphrase} onChange={(event) => setSystemPassphrase(event.target.value)} required /></label>
        <label className="form-field"><span className="field-label">再次輸入備份密碼</span><input className="form-control" type="password" autoComplete="new-password" minLength="8" maxLength="256" value={systemPassphraseConfirm} onChange={(event) => setSystemPassphraseConfirm(event.target.value)} required /></label>
        <button className="primary-action" type="submit" disabled={busy || systemPassphrase.length < 8}><Archive size={15} />{busy ? '處理中…' : '建立系統備份'}</button>
      </form>
      <p className="system-backup-note"><ShieldCheck size={15} />請把備份下載並存放在另一個安全位置。伺服器上的備份可能隨主機故障一起遺失。</p>
      {section === 'all' && <BackupList backups={backups.system} kind="system" busy={busy} onDelete={deleteBackup} />}
    </section>

    <section className="content-panel system-admin-backup-panel">
      <div className="panel-heading">
        <div><p className="panel-kicker">DATABASE BACKUP</p><h2>資料庫備份</h2><p>保存派車等實際使用資料。備份會保留在本機伺服器，可下載到其他位置。</p></div>
        <span className="panel-icon"><Database size={18} /></span>
      </div>
      <button className="primary-action" type="button" disabled={busy} onClick={createDatabaseBackup}><Database size={15} />{busy ? '處理中…' : '建立資料庫備份'}</button>
      {section === 'all' && <BackupList backups={backups.database} kind="database" busy={busy} onDelete={deleteBackup} />}
    </section>
    </>}

    {['all', 'functions', 'restore'].includes(section) && <>
    <section className="content-panel system-admin-backup-panel">
      <div className="panel-heading">
        <div><p className="panel-kicker">SYSTEM RESTORE</p><h2>系統還原</h2><p>只還原程式與設定，不會還原資料庫。還原前會自動保存目前系統；服務可能暫停一段時間。</p></div>
        <span className="panel-icon"><RefreshCw size={18} /></span>
      </div>
      <form className="system-backup-form" onSubmit={restoreSystem}>
        <label className="form-field"><span className="field-label">選擇系統備份</span><select className="form-select" value={restoreSystemFile} onChange={(event) => setRestoreSystemFile(event.target.value)} required><option value="">選擇備份</option>{backups.system.map((backup) => <option key={backup.filename} value={backup.filename}>{formatBackupTime(backup.createdAt)} · {backup.filename}</option>)}</select></label>
        <label className="form-field"><span className="field-label">備份密碼（至少 8 個字元）</span><input className="form-control" type="password" autoComplete="current-password" minLength="8" maxLength="256" value={restoreSystemPassphrase} onChange={(event) => setRestoreSystemPassphrase(event.target.value)} required /></label>
        <label className="form-field"><span className="field-label">輸入「還原系統」確認</span><input className="form-control" value={restoreSystemConfirmation} onChange={(event) => setRestoreSystemConfirmation(event.target.value)} autoComplete="off" required /></label>
        <button className="primary-action restore-action" type="submit" disabled={busy || !restoreSystemFile || restoreSystemPassphrase.length < 8 || restoreSystemConfirmation !== '還原系統'}><AlertTriangle size={15} />{busy ? '還原中…' : '還原系統'}</button>
      </form>
    </section>

    <section className="content-panel system-admin-backup-panel">
      <div className="panel-heading">
        <div><p className="panel-kicker">DATABASE RESTORE</p><h2>資料庫還原</h2><p>還原會取代目前資料。系統會先備份目前資料，還原失敗時會嘗試復原。</p></div>
        <span className="panel-icon"><RefreshCw size={18} /></span>
      </div>
      <form className="system-backup-form" onSubmit={restoreDatabase}>
        <label className="form-field"><span className="field-label">選擇資料庫備份</span><select className="form-select" value={restoreDatabaseFile} onChange={(event) => setRestoreDatabaseFile(event.target.value)} required><option value="">選擇備份</option>{backups.database.map((backup) => <option key={backup.filename} value={backup.filename}>{formatBackupTime(backup.createdAt)} · {backup.filename}</option>)}</select></label>
        <label className="form-field"><span className="field-label">輸入「還原資料庫」確認</span><input className="form-control" value={restoreDatabaseConfirmation} onChange={(event) => setRestoreDatabaseConfirmation(event.target.value)} autoComplete="off" required /></label>
        <button className="primary-action restore-action" type="submit" disabled={busy || !restoreDatabaseFile || restoreDatabaseConfirmation !== '還原資料庫'}><AlertTriangle size={15} />{busy ? '還原中…' : '還原資料庫'}</button>
      </form>
    </section>
    </>}
    </>}

    {['all', 'list'].includes(section) && <><section className="content-panel system-admin-backup-panel">
      <div className="panel-heading"><div><p className="panel-kicker">BACKUP LISTS</p><h2>備份清單</h2><p>系統備份與資料庫備份分頁瀏覽。</p></div></div>
      <h3>系統備份</h3><BackupList backups={backups.system} kind="system" busy={busy} onDelete={deleteBackup} />
      <h3>資料庫備份</h3><BackupList backups={backups.database} kind="database" busy={busy} onDelete={deleteBackup} />
    </section>

    <section className="content-panel system-admin-backup-panel">
      <div className="panel-heading">
        <div><p className="panel-kicker">OPERATION HISTORY</p><h2>備份與還原紀錄</h2><p>顯示最近 200 筆操作；紀錄另外保存，不會因資料庫還原而消失。</p></div>
        <div className="system-backup-heading-actions"><span className="panel-icon"><ShieldCheck size={18} /></span><button className="system-backup-delete" type="button" disabled={busy} onClick={() => loadData().catch((failure) => setMessage({ error: failure.message, success: '' }))}><RefreshCw size={14} />重新整理</button></div>
      </div>
      {operations.length ? <div className="table-responsive"><table className="data-table full-table"><thead><tr><th>時間</th><th>操作</th><th>操作者</th><th>備份檔</th><th>結果</th></tr></thead><tbody>{operations.map((entry, index) => {
        const actionNames = { 'system-backup': '系統備份', 'system-restore': '系統還原', 'database-backup': '資料庫備份', 'database-restore': '資料庫還原', 'backup-delete': '刪除備份' };
        const resultNames = { success: '成功', started: '處理中', 'failed-recovered': '失敗，已復原', 'failed-recovery-required': '失敗，需檢查' };
        const status = entry.result.startsWith('success:') ? `成功（${entry.result.slice(8)}）` : resultNames[entry.result] || entry.result;
        return <tr key={`${entry.time}-${index}`}><td>{new Date(entry.time).toLocaleString()}</td><td>{actionNames[entry.action] || entry.action}</td><td>{entry.actor}</td><td>{entry.filename || '—'}</td><td>{status}</td></tr>;
      })}</tbody></table></div> : <p className="backup-empty">尚無操作紀錄。</p>}
    </section></>}
  </div>;
}
