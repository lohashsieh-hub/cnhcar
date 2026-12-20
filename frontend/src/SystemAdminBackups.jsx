import { Fragment, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, CircleAlert, Database, Download, RefreshCw, ShieldCheck, Trash2, Upload } from 'lucide-react';

const maxDatabaseBackupSize = 10 * 1024 * 1024 * 1024;

async function request(url, options = {}) {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: options.headers || (options.body ? { 'Content-Type': 'application/json' } : {}),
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

function BackupList({ backups, busy, onDelete }) {
  const [page, setPage] = useState(1);
  const pageSize = 8;
  const pageCount = Math.max(1, Math.ceil(backups.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const visible = backups.slice((safePage - 1) * pageSize, safePage * pageSize);
  const visiblePages = pageCount <= 7
    ? Array.from({ length: pageCount }, (_, index) => index + 1)
    : [...new Set([1, safePage - 1, safePage, safePage + 1, pageCount].filter((number) => number >= 1 && number <= pageCount))];
  if (!backups.length) return <p className="backup-empty">目前沒有資料庫備份。</p>;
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
          <button type="button" className="system-backup-delete" disabled={busy} onClick={() => onDelete(backup)}>
            <Trash2 size={14} />刪除
          </button>
        </div>
      </div>
    ))}
    {pageCount > 1 && <nav className="pagination-bar" aria-label="資料庫備份清單分頁">
      <span>共 {backups.length} 筆 · 第 {safePage} / {pageCount} 頁</span>
      <div>
        <button type="button" className="trip-action-button" onClick={() => setPage(1)} disabled={safePage <= 1}>第一頁</button>
        <button type="button" className="trip-action-button" onClick={() => setPage(safePage - 1)} disabled={safePage <= 1}>上一頁</button>
        {visiblePages.map((number, index) => <Fragment key={number}>{index > 0 && number - visiblePages[index - 1] > 1 && <span aria-hidden="true">…</span>}<button type="button" className={`pagination-number ${number === safePage ? 'selected' : ''}`} onClick={() => setPage(number)}>{number}</button></Fragment>)}
        <button type="button" className="trip-action-button" onClick={() => setPage(safePage + 1)} disabled={safePage >= pageCount}>下一頁</button>
        <button type="button" className="trip-action-button" onClick={() => setPage(pageCount)} disabled={safePage >= pageCount}>最後一頁</button>
      </div>
    </nav>}
  </div>;
}

export default function SystemAdminBackups({ section = 'all' }) {
  const [backups, setBackups] = useState([]);
  const [operations, setOperations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ error: '', success: '' });
  const [databaseUploadFile, setDatabaseUploadFile] = useState(null);
  const [restoreDatabaseFile, setRestoreDatabaseFile] = useState('');
  const [restoreDatabaseConfirmation, setRestoreDatabaseConfirmation] = useState('');
  const uploadInput = useRef(null);

  async function loadData() {
    const [backupResult, operationResult] = await Promise.all([
      request('/api/admin/backups'),
      request('/api/admin/operations'),
    ]);
    setBackups(backupResult.database || []);
    setOperations(operationResult.entries || []);
    setRestoreDatabaseFile((current) => backupResult.database?.some((item) => item.filename === current)
      ? current : backupResult.database?.[0]?.filename || '');
  }

  useEffect(() => {
    loadData().catch((failure) => setMessage({ error: failure.message, success: '' })).finally(() => setLoading(false));
  }, []);

  async function runAction(action, successMessage) {
    setBusy(true);
    setMessage({ error: '', success: '' });
    try {
      const result = await action();
      await loadData();
      setMessage({
        error: '',
        success: typeof successMessage === 'function' ? successMessage(result) : successMessage,
      });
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

  async function uploadDatabaseBackup() {
    if (!databaseUploadFile) {
      setMessage({ error: '請先選取完整資料庫 dump。', success: '' });
      return;
    }
    if (databaseUploadFile.size > maxDatabaseBackupSize) {
      setMessage({ error: '檔案超過 10 GB 上限。', success: '' });
      return;
    }
    const uploaded = await runAction(
      () => request('/api/admin/backups/database/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: databaseUploadFile,
      }),
      (result) => `資料庫 dump 已上傳並驗證；尚未還原。SHA-256：${result.sha256}`,
    );
    if (uploaded) {
      setDatabaseUploadFile(null);
      if (uploadInput.current) uploadInput.current.value = '';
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

  async function deleteBackup(backup) {
    if (!window.confirm(`確定刪除 ${backup.filename}？刪除後無法復原。`)) return;
    await runAction(
      () => request(`/api/admin/backups/${encodeURIComponent(backup.filename)}`, { method: 'DELETE' }),
      '資料庫備份已刪除。',
    );
  }

  if (loading) return <section className="system-admin-backups"><div className="content-panel">正在讀取備份清單…</div></section>;

  return <div className="system-admin-backups">
    {message.error && <div className="form-error" role="alert"><CircleAlert size={16} />{message.error}</div>}
    {message.success && <div className="success-bar" role="status"><Check size={16} />{message.success}</div>}

    {section === 'all' && <>
      <section className="content-panel system-admin-backup-panel">
        <div className="panel-heading">
          <div><p className="panel-kicker">DATABASE BACKUP</p><h2>資料庫備份</h2><p>保存系統資料；建立後可下載至其他安全位置。</p></div>
          <span className="panel-icon"><Database size={18} /></span>
        </div>
        <button className="primary-action" type="button" disabled={busy} onClick={createDatabaseBackup}><Database size={15} />{busy ? '處理中…' : '建立資料庫備份'}</button>
      </section>

      <section className="content-panel system-admin-backup-panel">
        <div className="panel-heading">
          <div><p className="panel-kicker">UPLOAD DATABASE DUMP</p><h2>從 USB 上傳資料庫 dump</h2><p>在操作電腦插入 USB，選取完整 PostgreSQL custom-format `.dump` 檔案，上傳到這台伺服器。</p></div>
          <span className="panel-icon"><Upload size={18} /></span>
        </div>
        <div className="system-backup-form">
          <label className="form-field">
            <span className="field-label">選擇完整資料庫 dump（最大 10 GB）</span>
            <input
              ref={uploadInput}
              className="form-control"
              type="file"
              accept=".dump,application/octet-stream"
              onChange={(event) => setDatabaseUploadFile(event.target.files?.[0] || null)}
              disabled={busy}
            />
          </label>
          {databaseUploadFile && <p>{databaseUploadFile.name} · {formatSize(databaseUploadFile.size)}</p>}
          <button className="primary-action" type="button" disabled={busy || !databaseUploadFile} onClick={uploadDatabaseBackup}>
            <Upload size={15} />{busy ? '上傳與驗證中…' : '上傳並驗證'}
          </button>
        </div>
        <p>上傳只會將 dump 加入資料庫備份清單，不會自動還原。請先確認檔案來源、checksum、程式版本及資料庫版本；dump 可能包含受控資料。</p>
      </section>

      <section className="content-panel system-admin-backup-panel">
        <div className="panel-heading">
          <div><p className="panel-kicker">DATABASE RESTORE</p><h2>資料庫還原</h2><p>還原會取代目前資料。系統會先備份目前資料，還原失敗時會嘗試復原。</p></div>
          <span className="panel-icon"><RefreshCw size={18} /></span>
        </div>
        <form className="system-backup-form" onSubmit={restoreDatabase}>
          <label className="form-field"><span className="field-label">選擇資料庫備份</span><select className="form-select" value={restoreDatabaseFile} onChange={(event) => setRestoreDatabaseFile(event.target.value)} required><option value="">選擇備份</option>{backups.map((backup) => <option key={backup.filename} value={backup.filename}>{formatBackupTime(backup.createdAt)} · {backup.filename}</option>)}</select></label>
          <label className="form-field"><span className="field-label">輸入「還原資料庫」確認</span><input className="form-control" value={restoreDatabaseConfirmation} onChange={(event) => setRestoreDatabaseConfirmation(event.target.value)} autoComplete="off" required /></label>
          <button className="primary-action restore-action" type="submit" disabled={busy || !restoreDatabaseFile || restoreDatabaseConfirmation !== '還原資料庫'}><AlertTriangle size={15} />{busy ? '還原中…' : '還原資料庫'}</button>
        </form>
      </section>
    </>}

    {['all', 'list'].includes(section) && <>
      <section className="content-panel system-admin-backup-panel">
        <div className="panel-heading">
          <div><p className="panel-kicker">DATABASE BACKUP LIST</p><h2>資料庫備份清單</h2><p>下載、刪除已建立或已上傳的完整資料庫備份。</p></div>
        </div>
        <BackupList backups={backups} busy={busy} onDelete={deleteBackup} />
      </section>

      <section className="content-panel system-admin-backup-panel">
        <div className="panel-heading">
          <div><p className="panel-kicker">OPERATION HISTORY</p><h2>備份與還原紀錄</h2><p>顯示最近 200 筆資料庫備份與還原操作。</p></div>
          <div className="system-backup-heading-actions"><span className="panel-icon"><ShieldCheck size={18} /></span><button className="system-backup-delete" type="button" disabled={busy} onClick={() => loadData().catch((failure) => setMessage({ error: failure.message, success: '' }))}><RefreshCw size={14} />重新整理</button></div>
        </div>
        {operations.length ? <div className="table-responsive"><table className="data-table full-table"><thead><tr><th>時間</th><th>操作</th><th>操作者</th><th>備份檔</th><th>結果</th></tr></thead><tbody>{operations.map((entry, index) => {
          const actionNames = { 'system-backup': '舊系統備份紀錄', 'system-restore': '舊系統還原紀錄', 'database-backup': '資料庫備份', 'database-backup-upload': '上傳資料庫備份', 'database-restore': '資料庫還原', 'backup-delete': '刪除資料庫備份' };
          const resultNames = { success: '成功', started: '處理中', 'failed-recovered': '失敗，已復原', 'failed-recovery-required': '失敗，需檢查' };
          const status = entry.result.startsWith('success:') ? `成功（${entry.result.slice(8)}）` : resultNames[entry.result] || entry.result;
          return <tr key={`${entry.time}-${index}`}><td>{new Date(entry.time).toLocaleString()}</td><td>{actionNames[entry.action] || entry.action}</td><td>{entry.actor}</td><td>{entry.filename || '—'}</td><td>{status}</td></tr>;
        })}</tbody></table></div> : <p className="backup-empty">尚無操作紀錄。</p>}
      </section>
    </>}
  </div>;
}
