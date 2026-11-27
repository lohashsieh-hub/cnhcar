import { Fragment, useEffect, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Building2,
  CalendarDays,
  CarFront,
  Check,
  ChevronRight,
  ChevronLeft,
  CircleAlert,
  Clock3,
  History,
  LayoutDashboard,
  List,
  LogOut,
  Pencil,
  Plus,
  Power,
  Printer,
  RefreshCw,
  Route,
  Search,
  Send,
  Truck,
  UserRound,
  X,
} from 'lucide-react';
import {
  addCalendarDays,
  buildCalendarResources,
  calendarDateKey,
  calendarDateLabel,
  calendarTimeLabel,
  getCalendarDates,
  getCalendarRange,
  getResourceDayEvents,
  selectCalendarDispatches,
} from './dispatchCalendar.js';
const navigation = [
  { id: 'overview', label: '營運總覽', icon: LayoutDashboard },
  { id: 'master-data', label: '基礎資料1', icon: Building2 },
  { id: 'master-data-2', label: '基礎資料2', icon: Building2 },
  { id: 'requests', label: '派車單', icon: CalendarDays },
  { id: 'dispatches', label: '派車安排', icon: Truck },
  { id: 'dispatch-history', label: '派車異動', icon: History },
  { id: 'trips', label: '行駛紀錄表', icon: Route },
  { id: 'driver-records', label: '駕駛請假／加班', icon: CalendarDays },
  { id: 'reports', label: '營運報表', icon: Activity },
];
const statusLabels = {
  submitted: '待處理',
  pending: '待處理',
  available: '啟用',
  in_use: '使用中',
  maintenance: '維修中',
  disabled: '已停用',
  pending_correction: '待補正',
  cancellation_requested: '取消待審',
  needs_correction: '待補正',
  returned: '待補正',
  approved: '已派車',
  assigned: '已派車',
  in_progress: '行程中',
  completed: '已完成',
  cancelled: '已取消',
  rejected: '未派成',
};
const vehicleTypeOptions = ['復康巴士', '救護車', '電動車', '8人座', '1+12人座中巴', '2+8人座中巴', '機車'];
const bookingCategories = [
  ['emergency_outbound', '急診-去'],
  ['emergency_return', '急診-回'],
  ['outpatient', '門診'],
  ['discharge', '出院'],
  ['official_business', '公差'],
  ['daycare', '日照'],
];
const bookingCategoryLabels = Object.fromEntries(bookingCategories);
const medicalCategoryCodes = new Set(['emergency_outbound', 'emergency_return', 'outpatient', 'discharge']);
const emptyBookingForm = {
  unitId: '',
  requesterName: '',
  selfDrive: 'no',
  selfDriveDriverName: '',
  hasInfectiousDisease: 'no',
  useDate: '',
  startTime: '',
  endTime: '',
  requestedVehicleType: '',
  tripType: 'single',
  requestCategory: '',
  residentName: '',
  medicalInstitutionId: '',
  paymentType: '',
  destination: '',
  passengerCount: '1',
  notes: '',
};
const emptyUnitForm = { name: '' };
const emptyPersonForm = { name: '' };
const emptyVehicleForm = { plateNo: '', vehicleType: '', seats: '5', status: 'available' };
const emptyDispatchForm = { vehicleId: '', driverPersonId: '', scheduledStartTime: '', scheduledEndTime: '', notes: '' };
function PublicBookingForm() {
  const [options, setOptions] = useState({ units: [], medicalInstitutions: [], vehicleTypes: vehicleTypeOptions });
  const [values, setValues] = useState(emptyBookingForm);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { fetch('/api/public/booking-options').then(async (response) => { if (!response.ok) throw new Error('無法載入派車單選項'); setOptions(await response.json()); }).catch((failure) => setError(failure.message)); }, []);
  const medicalCategory = medicalCategoryCodes.has(values.requestCategory);
  const locationCategory = ['official_business', 'daycare'].includes(values.requestCategory);
  const updateValue = (event) => setValues((current) => ({ ...current, [event.target.name]: event.target.value }));
  async function submit(event) {
    event.preventDefault(); setSaving(true); setError(''); setMessage('');
    try {
      const categoryLabel = bookingCategories.find(([code]) => code === values.requestCategory)?.[1] || '';
      const response = await fetch('/api/public/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        unitId: Number(values.unitId), requesterName: values.requesterName.trim(),
        bookingType: values.selfDrive === 'yes' ? 'self_drive' : 'dispatch', selfDriveDriverName: values.selfDriveDriverName.trim(),
        hasInfectiousDisease: values.hasInfectiousDisease === 'yes', useDate: values.useDate,
        startTime: `${values.useDate} ${values.startTime}:00`, endTime: `${values.useDate} ${values.endTime}:00`,
        requestedVehicleType: values.requestedVehicleType, tripType: values.tripType, requestCategory: values.requestCategory,
        purpose: categoryLabel, residentName: medicalCategory ? values.residentName.trim() : '',
        medicalInstitutionId: medicalCategory ? Number(values.medicalInstitutionId) : null,
        paymentType: medicalCategory ? values.paymentType : null,
        destination: values.requestCategory === 'daycare' ? '市區' : values.destination.trim(),
        passengerCount: Number(values.passengerCount), notes: values.notes.trim(),
      }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.message || '送出失敗');
      setMessage(`派車單已建立，單號：${result.requestNo}`);
      setValues(emptyBookingForm);
    } catch (failure) { setError(failure.message); } finally { setSaving(false); }
  }
  return <main className="auth-shell"><section className="content-panel booking-panel" style={{ width: 'min(900px, 96vw)', margin: '32px auto', padding: 28 }}><p className="panel-kicker">DISPATCH ORDER</p><h1>公務車預約填寫</h1><p>送出後會建立派車單並進入後台待調度清單。</p>{message && <div className="success-bar" role="status">{message}</div>}{error && <div className="form-error" role="alert">{error}</div>}<form className="booking-form" onSubmit={submit}><div className="form-grid">
    <label className="form-field"><span className="field-label">單位 <b>*</b></span><select className="form-select" name="unitId" value={values.unitId} onChange={updateValue} required><option value="">請選擇單位</option>{options.units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}</select></label>
    <label className="form-field"><span className="field-label">申請人 <b>*</b></span><input className="form-control" name="requesterName" value={values.requesterName} onChange={updateValue} maxLength="80" required /></label>
    <label className="form-field"><span className="field-label">自駕 <b>*</b></span><select className="form-select" name="selfDrive" value={values.selfDrive} onChange={updateValue}><option value="no">否</option><option value="yes">是</option></select></label>
    {values.selfDrive === 'yes' && <label className="form-field"><span className="field-label">駕駛人 <b>*</b></span><input className="form-control" name="selfDriveDriverName" value={values.selfDriveDriverName} onChange={updateValue} maxLength="80" required /></label>}
    {!['official_business', 'daycare'].includes(values.requestCategory) && <label className="form-field"><span className="field-label">傳染病 <b>*</b></span><select className="form-select" name="hasInfectiousDisease" value={values.hasInfectiousDisease} onChange={updateValue}><option value="no">否</option><option value="yes">是</option></select></label>}
    <label className="form-field"><span className="field-label">用車日期 <b>*</b></span><input className="form-control" type="date" name="useDate" value={values.useDate} onChange={updateValue} required /></label>
    <label className="form-field"><span className="field-label">起始時間 <b>*</b></span><input className="form-control" type="time" name="startTime" value={values.startTime} onChange={updateValue} required /></label>
    <label className="form-field"><span className="field-label">結束時間 <b>*</b></span><input className="form-control" type="time" name="endTime" value={values.endTime} onChange={updateValue} required /></label>
    <label className="form-field"><span className="field-label">車輛種類 <b>*</b></span><select className="form-select" name="requestedVehicleType" value={values.requestedVehicleType} onChange={updateValue} required><option value="">請選擇車種</option>{options.vehicleTypes.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
    <label className="form-field"><span className="field-label">趟次 <b>*</b></span><select className="form-select" name="tripType" value={values.tripType} onChange={updateValue}><option value="single">單趟</option><option value="round_trip">來回</option></select></label>
    <label className="form-field"><span className="field-label">類別 <b>*</b></span><select className="form-select" name="requestCategory" value={values.requestCategory} onChange={(event) => setValues((current) => ({ ...current, requestCategory: event.target.value, destination: event.target.value === 'daycare' ? '市區' : '', hasInfectiousDisease: 'no', residentName: '', medicalInstitutionId: '', paymentType: '' }))} required><option value="">請選擇類別</option>{bookingCategories.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>
    {medicalCategory && <>
      <label className="form-field"><span className="field-label">住民姓名 <b>*</b></span><input className="form-control" name="residentName" value={values.residentName} onChange={updateValue} maxLength="80" required /></label>
      <label className="form-field"><span className="field-label">醫療院所 <b>*</b></span><select className="form-select" name="medicalInstitutionId" value={values.medicalInstitutionId} onChange={updateValue} required><option value="">請選擇院所</option>{options.medicalInstitutions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className="form-field"><span className="field-label">身分 <b>*</b></span><select className="form-select" name="paymentType" value={values.paymentType} onChange={updateValue} required><option value="">請選擇</option><option value="public">公費</option><option value="private">自費</option></select></label>
    </>}
    {locationCategory && <label className="form-field"><span className="field-label">地點 <b>*</b></span>{values.requestCategory === 'daycare' ? <input className="form-control" value="市區" readOnly /> : <input className="form-control" name="destination" value={values.destination} onChange={updateValue} maxLength="160" required />}</label>}
    {values.requestCategory === 'daycare' && <input type="hidden" name="destination" value="市區" />}
    <label className="form-field"><span className="field-label">乘車人數 <b>*</b></span><input className="form-control" type="number" name="passengerCount" value={values.passengerCount} onChange={updateValue} min="1" max="100" required /></label>
    <label className="form-field form-field-wide"><span className="field-label">備註</span><textarea className="form-control" name="notes" value={values.notes} onChange={updateValue} rows="2" maxLength="500" /></label>
    </div><button className="primary-action" type="submit" disabled={saving}>{saving ? '送出中…' : '送出並建立派車單'}</button></form></section></main>;
}
function formatDate(value, options = {}) {
  if (!value) return '未設定';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '未設定';
  return new Intl.DateTimeFormat('zh-TW', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...options,
  }).format(date);
}
function toDateTimeInput(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function formatAuditDetails(audit) {
  try {
    const details = JSON.parse(audit.details);
    if (audit.action === 'cancel') {
      return `取消原因：${details.reason || '未提供'}；原安排：${details.vehicle || '未指定車輛'} / ${details.driver || '未指定駕駛'}`;
    }
    if (audit.action === 'reassign') {
      const from = details.from || {};
      const to = details.to || {};
      return `車輛 ${from.vehicle || '—'} → ${to.vehicle || '—'}；駕駛 ${from.driver || '—'} → ${to.driver || '—'}`;
    }
    return audit.details;
  } catch {
    return audit.details;
  }
}
function statusClass(status) {
  if (['completed', 'available'].includes(status)) return 'status-good';
  if (['in_progress', 'assigned', 'approved'].includes(status)) return 'status-active';
  if (['cancelled', 'rejected', 'disabled'].includes(status)) return 'status-muted';
  return 'status-pending';
}
function StatusBadge({ status }) {
  return <span className={`status-badge ${statusClass(status)}`}>{statusLabels[status] || status || '未設定'}</span>;
}
function Metric({ label, value, note, icon: Icon, tone, trend }) {
  return (
    <article className="metric-panel">
      <div className={`metric-icon ${tone}`}><Icon size={19} strokeWidth={2} /></div>
      <p className="metric-label">{label}</p>
      <div className="metric-value-row">
        <strong className="metric-value">{value}</strong>
        {trend && <span className="metric-trend"><ArrowUpRight size={14} />{trend}</span>}
      </div>
      <p className="metric-note">{note}</p>
    </article>
  );
}
function EmptyState({ title, message }) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><CalendarDays size={21} /></div>
      <strong>{title}</strong>
      <span>{message}</span>
    </div>
  );
}
function App() {
  const [activePage, setActivePage] = useState('overview');
  const [authUser, setAuthUser] = useState(null);
  const [loginForm, setLoginForm] = useState({ username: '', password: '' });
  const [loginMessage, setLoginMessage] = useState('');
  const [loginPending, setLoginPending] = useState(false);
  const [dashboard, setDashboard] = useState(null);
  const [requests, setRequests] = useState([]);
  const [driverLeaves, setDriverLeaves] = useState([]);
  const [driverOvertime, setDriverOvertime] = useState([]);
  const [driverRecordForm, setDriverRecordForm] = useState({ type: 'leave', driverPersonId: '', startDate: '', endDate: '', workDate: '', startTime: '', endTime: '', hours: '', reason: '' });
  const [dispatches, setDispatches] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [vehicles, setVehicles] = useState([]);
  const [units, setUnits] = useState([]);
  const [medicalInstitutions, setMedicalInstitutions] = useState([]);
  const [persons, setPersons] = useState([]);
  const [roles, setRoles] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [apiOnline, setApiOnline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [unitForm, setUnitForm] = useState(emptyUnitForm);
  const [personForm, setPersonForm] = useState(emptyPersonForm);
  const [unitMessage, setUnitMessage] = useState({ error: '', success: '' });
  const [personMessage, setPersonMessage] = useState({ error: '', success: '' });
  const [institutionForm, setInstitutionForm] = useState({ name: '' });
  const [institutionMessage, setInstitutionMessage] = useState({ error: '', success: '' });
  const [savingInstitution, setSavingInstitution] = useState(false);
  const [savingUnit, setSavingUnit] = useState(false);
  const [savingPerson, setSavingPerson] = useState(false);
  const [vehicleForm, setVehicleForm] = useState(emptyVehicleForm);
  const [vehicleMessage, setVehicleMessage] = useState({ error: '', success: '' });
  const [savingVehicle, setSavingVehicle] = useState(false);
  const [assigningRequestId, setAssigningRequestId] = useState(null);
  const [dispatchForm, setDispatchForm] = useState(emptyDispatchForm);
  const [executionForm, setExecutionForm] = useState({ vehicleId: '', driverPersonId: '', outboundIds: [], returnIds: [], outboundStart: '', outboundEnd: '', returnStart: '', returnEnd: '', notes: '' });
  const [dispatchError, setDispatchError] = useState('');
  const [dispatchSuccess, setDispatchSuccess] = useState('');
  const [savingDispatch, setSavingDispatch] = useState(false);
  const [tripUpdatingId, setTripUpdatingId] = useState(null);
  const [tripMessage, setTripMessage] = useState({ error: '', success: '' });
  const [mileageDialog, setMileageDialog] = useState(null);
  const [mileageValue, setMileageValue] = useState('');
  const [mileageDialogError, setMileageDialogError] = useState('');
  const [reassigningDispatchId, setReassigningDispatchId] = useState(null);
  const [reassignmentForm, setReassignmentForm] = useState(emptyDispatchForm);
  const [reassignmentError, setReassignmentError] = useState('');
  const [reassignmentSuccess, setReassignmentSuccess] = useState('');
  const [cancelingDispatchId, setCancelingDispatchId] = useState(null);
  const [dispatchView, setDispatchView] = useState('list');
  const [calendarView, setCalendarView] = useState('week');
  const [calendarDate, setCalendarDate] = useState(() => new Date());
  const [calendarResourceMode, setCalendarResourceMode] = useState('vehicle');
  const [selectedCalendarDispatch, setSelectedCalendarDispatch] = useState(null);
  const [accountForm, setAccountForm] = useState({ username: '', email: '', password: '', roleIds: [], personId: '', status: 'active' });
  const [accountMessage, setAccountMessage] = useState({ error: '', success: '' });
  const [savingAccount, setSavingAccount] = useState(false);
  const [editingRecord, setEditingRecord] = useState(null);
  const [entityForm, setEntityForm] = useState({});
  const [entityMessage, setEntityMessage] = useState({ error: '', success: '' });
  const [savingEntity, setSavingEntity] = useState(false);
  const [reportFilters, setReportFilters] = useState({
    startDate: '',
    endDate: '',
    unitId: 'all',
    vehicleId: 'all',
    status: 'all',
  });
  async function loadData({ quiet = false } = {}) {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const sessionResponse = await fetch('/api/auth/me');
      if (sessionResponse.status === 401) {
        setAuthUser(null);
        setApiOnline(true);
        return;
      }
      if (!sessionResponse.ok) throw new Error(`登入狀態確認失敗（${sessionResponse.status}）`);
      const sessionData = await sessionResponse.json();
      const currentUser = sessionData.user;
      const currentRoleCodes = currentUser.roleCodes || (currentUser.roleCode ? [currentUser.roleCode] : []);
      const isAdmin = currentRoleCodes.includes('admin');
      const canManageMasterData = currentRoleCodes.some((role) => ['admin', 'administrative_admin'].includes(role));
      const canOperateFleet = currentRoleCodes.some((role) => ['admin', 'administrative_admin', 'dispatcher'].includes(role));
      setAuthUser(currentUser);
      const endpoints = {
        health: fetch('/api/health'),
        requests: fetch('/api/requests'),
        dispatches: fetch('/api/dispatches'),
        units: fetch('/api/units'),
        persons: fetch('/api/persons'),
        vehicles: fetch('/api/vehicles'),
      };
      if (canManageMasterData) endpoints.medicalInstitutions = fetch('/api/medical-institutions');
      if (canOperateFleet) {
        endpoints.dashboard = fetch('/api/reports/dashboard');
        endpoints.auditLogs = fetch('/api/audit-logs');
      }
      if (currentRoleCodes.some((role) => ['admin', 'administrative_admin', 'dispatcher', 'driver'].includes(role))) {
        endpoints.driverLeaves = fetch('/api/driver-leaves');
        endpoints.driverOvertime = fetch('/api/driver-overtime');
      }
      if (isAdmin) {
        endpoints.roles = fetch('/api/roles');
        endpoints.accounts = fetch('/api/accounts');
      }
      const entries = await Promise.all(Object.entries(endpoints).map(async ([key, responsePromise]) => [key, await responsePromise]));
      const failedResponse = entries.find(([, response]) => !response.ok)?.[1];
      if (failedResponse) {
        const body = await failedResponse.json().catch(() => ({}));
        if (failedResponse.status === 401) {
          setAuthUser(null);
          return;
        }
        throw new Error(body.message || `API 回應錯誤（${failedResponse.status}）`);
      }
      const data = Object.fromEntries(await Promise.all(entries.map(async ([key, response]) => [key, await response.json()])));
      setDashboard(data.dashboard || null);
      setRequests(data.requests || []);
      setDriverLeaves(data.driverLeaves || []);
      setDriverOvertime(data.driverOvertime || []);
      setDispatches(data.dispatches || []);
      setUnits(data.units || []);
      setMedicalInstitutions(data.medicalInstitutions || []);
      setPersons(data.persons || []);
      setVehicles(data.vehicles || []);
      setRoles(data.roles || []);
      setAccounts(data.accounts || []);
      setAuditLogs(data.auditLogs || []);
      setApiOnline(true);
    } catch (loadError) {
      setApiOnline(false);
      setError(loadError.message || '目前無法連線到系統資料。');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }
  useEffect(() => {
    if (window.location.pathname !== '/book') loadData();
  }, []);
  async function submitLogin(event) {
    event.preventDefault();
    setLoginPending(true);
    setLoginMessage('');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(loginForm),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '登入失敗，請檢查帳號與密碼。');
      setActivePage('overview');
      setLoginForm({ username: '', password: '' });
      await loadData();
    } catch (loginError) {
      setLoginMessage(loginError.message || '登入失敗，請稍後再試。');
    } finally {
      setLoginPending(false);
    }
  }
  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setAuthUser(null);
    setDashboard(null);
    setRequests([]);
    setDispatches([]);
    setUnits([]);
    setMedicalInstitutions([]);
    setPersons([]);
    setVehicles([]);
    setAccounts([]);
    setRoles([]);
    setAuditLogs([]);
    setError('');
    setEditingRecord(null);
    setEntityForm({});
    setEntityMessage({ error: '', success: '' });
    setActivePage('overview');
    setLoading(false);
  }
  async function submitExecution(event) {
    event.preventDefault();
    const legs = [
      { legType: 'outbound', requestLegIds: executionForm.outboundIds.map(Number), scheduledStartTime: executionForm.outboundStart.replace('T', ' '), scheduledEndTime: executionForm.outboundEnd.replace('T', ' ') },
      { legType: 'return', requestLegIds: executionForm.returnIds.map(Number), scheduledStartTime: executionForm.returnStart.replace('T', ' '), scheduledEndTime: executionForm.returnEnd.replace('T', ' ') },
    ];
    const response = await fetch('/api/executions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vehicleId: Number(executionForm.vehicleId), driverPersonId: Number(executionForm.driverPersonId), notes: executionForm.notes, legs }) });
    const result = await response.json();
    if (!response.ok) { setDispatchError(result.message || '建立執行單失敗'); return; }
    setDispatchError(''); setDispatchSuccess(`執行單 #${result.id} 已建立並關聯去程與回程預約`);
    setExecutionForm({ vehicleId: '', driverPersonId: '', outboundIds: [], returnIds: [], outboundStart: '', outboundEnd: '', returnStart: '', returnEnd: '', notes: '' });
    await loadData({ quiet: true });
  }
  async function submitDriverRecord(event) {
    event.preventDefault();
    const isLeave = driverRecordForm.type === 'leave';
    const url = isLeave ? '/api/driver-leaves' : '/api/driver-overtime';
    const body = isLeave
      ? { driverPersonId: driverRecordForm.driverPersonId || undefined, startDate: driverRecordForm.startDate, endDate: driverRecordForm.endDate, reason: driverRecordForm.reason }
      : { driverPersonId: driverRecordForm.driverPersonId || undefined, workDate: driverRecordForm.workDate, startTime: driverRecordForm.startTime.replace('T', ' '), endTime: driverRecordForm.endTime.replace('T', ' '), hours: Number(driverRecordForm.hours), reason: driverRecordForm.reason };
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) { setError(result.message || '送出申請失敗'); return; }
    setDriverRecordForm((current) => ({ ...current, startDate: '', endDate: '', workDate: '', startTime: '', endTime: '', hours: '', reason: '' }));
    await loadData({ quiet: true });
  }
  async function reviewDriverRecord(kind, id, status) {
    const response = await fetch(`/api/driver-${kind}/${id}/review`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) });
    const result = await response.json();
    if (!response.ok) { setError(result.message || '審核失敗'); return; }
    await loadData({ quiet: true });
  }
  async function requestAction(request, action, body) {
    const url = action === 'status' ? `/api/requests/${request.id}/status`
      : action === 'review' ? `/api/requests/${request.id}/cancellation-review`
        : `/api/requests/${request.id}/cancel`;
    try {
      const response = await fetch(url, { method: action === 'status' ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '案件操作失敗');
      await loadData({ quiet: true });
    } catch (actionError) { setError(actionError.message); }
  }
  async function submitUnit(event) {
    event.preventDefault();
    setUnitMessage({ error: '', success: '' });
    setSavingUnit(true);
    try {
      const response = await fetch('/api/units', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: unitForm.name.trim(),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `新增單位失敗（${response.status}）`);
      setUnitForm(emptyUnitForm);
      setUnitMessage({ error: '', success: `已新增單位：${result.name}` });
      await loadData({ quiet: true });
    } catch (submitError) {
      setUnitMessage({ error: submitError.message || '新增單位失敗，請稍後再試。', success: '' });
    } finally {
      setSavingUnit(false);
    }
  }
  async function submitPerson(event) {
    event.preventDefault();
    setPersonMessage({ error: '', success: '' });
    setSavingPerson(true);
    try {
      const response = await fetch('/api/persons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: personForm.name.trim(),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `新增人員失敗（${response.status}）`);
      setPersonForm(emptyPersonForm);
      setPersonMessage({ error: '', success: `已新增人員：${result.name}` });
      await loadData({ quiet: true });
    } catch (submitError) {
      setPersonMessage({ error: submitError.message || '新增人員失敗，請稍後再試。', success: '' });
    } finally {
      setSavingPerson(false);
    }
  }
  async function submitVehicle(event) {
    event.preventDefault();
    setVehicleMessage({ error: '', success: '' });
    setSavingVehicle(true);
    try {
      const response = await fetch('/api/vehicles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plateNo: vehicleForm.plateNo.trim().toUpperCase(),
          vehicleType: vehicleForm.vehicleType,
          seats: Number(vehicleForm.seats),
          status: vehicleForm.status,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = response.status === 409 ? '此車牌已登錄，請確認車牌號碼。' : result.message;
        throw new Error(message || `新增車輛失敗（${response.status}）`);
      }
      setVehicleForm(emptyVehicleForm);
      setVehicleMessage({ error: '', success: `已新增車輛：${result.plate_no}` });
      await loadData({ quiet: true });
    } catch (submitError) {
      setVehicleMessage({ error: submitError.message || '新增車輛失敗，請稍後再試。', success: '' });
    } finally {
      setSavingVehicle(false);
    }
  }
  async function submitInstitution(event) {
    event.preventDefault();
    setInstitutionMessage({ error: '', success: '' });
    setSavingInstitution(true);
    try {
      const response = await fetch('/api/medical-institutions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: institutionForm.name.trim() }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '新增醫療院所失敗');
      setInstitutionForm({ name: '' });
      setInstitutionMessage({ error: '', success: `已新增醫療院所：${result.name}` });
      await loadData({ quiet: true });
    } catch (submitError) {
      setInstitutionMessage({ error: submitError.message || '新增醫療院所失敗', success: '' });
    } finally { setSavingInstitution(false); }
  }
  async function toggleInstitutionStatus(institution) {
    const nextStatus = institution.status === 'disabled' ? 'active' : 'disabled';
    const action = nextStatus === 'active' ? '啟用' : '停用';
    if (!window.confirm(`確定要${action}醫療院所「${institution.name}」嗎？歷史派車單會保留原資料。`)) return;
    try {
      const response = await fetch(`/api/medical-institutions/${institution.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: nextStatus }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `${action}失敗`);
      setInstitutionMessage({ error: '', success: `已${action}醫療院所：${institution.name}` });
      await loadData({ quiet: true });
    } catch (statusError) { setInstitutionMessage({ error: statusError.message || `${action}失敗`, success: '' }); }
  }
  function openDispatchForm(request) {
    setAssigningRequestId(request.id);
    setDispatchForm({
      ...emptyDispatchForm,
      scheduledStartTime: toDateTimeInput(request.startTime),
      scheduledEndTime: toDateTimeInput(request.endTime),
    });
    setDispatchError('');
    setDispatchSuccess('');
  }
  async function submitDispatch(event, request) {
    event.preventDefault();
    setDispatchError('');
    setDispatchSuccess('');
    if (new Date(dispatchForm.scheduledEndTime) <= new Date(dispatchForm.scheduledStartTime)) {
      setDispatchError('預計還車時間必須晚於出車時間。');
      return;
    }
    setSavingDispatch(true);
    try {
      const driverPersonId = request.bookingType === 'self_drive'
        ? request.actualDriverPersonId
        : Number(dispatchForm.driverPersonId);
      const response = await fetch(`/api/requests/${request.id}/dispatch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vehicleId: Number(dispatchForm.vehicleId),
          driverPersonId,
          dispatchStatus: 'assigned',
          scheduledStartTime: `${dispatchForm.scheduledStartTime.replace('T', ' ')}:00`,
          scheduledEndTime: `${dispatchForm.scheduledEndTime.replace('T', ' ')}:00`,
          notes: dispatchForm.notes.trim(),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `派車失敗（${response.status}）`);
      setDispatchSuccess(`案件 ${request.requestNo} 已完成派車。`);
      setAssigningRequestId(null);
      await loadData({ quiet: true });
    } catch (submitError) {
      setDispatchError(submitError.message || '派車失敗，請檢查時段及資源。');
    } finally {
      setSavingDispatch(false);
    }
  }
  async function submitAccount(event) {
    event.preventDefault();
    setAccountMessage({ error: '', success: '' });
    setSavingAccount(true);
    try {
      const response = await fetch('/api/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: accountForm.username.trim(),
          email: accountForm.email.trim(),
          password: accountForm.password,
          roleIds: accountForm.roleIds.map(Number),
          personId: accountForm.personId ? Number(accountForm.personId) : null,
          status: accountForm.status,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `新增帳號失敗（${response.status}）`);
      setAccountForm({ username: '', email: '', password: '', roleIds: [], personId: '', status: 'active' });
      setAccountMessage({ error: '', success: `已新增帳號：${result.username}` });
      await loadData({ quiet: true });
    } catch (submitError) {
      setAccountMessage({ error: submitError.message || '新增帳號失敗，請稍後再試。', success: '' });
    } finally {
      setSavingAccount(false);
    }
  }
  function openEntityEditor(type, record) {
    setEditingRecord({ type, id: record.id });
    setEntityMessage({ error: '', success: '' });
    if (type === 'unit') {
      setEntityForm({ name: record.name || '' });
    } else if (type === 'person') {
      setEntityForm({ name: record.name || '' });
    } else if (type === 'medical-institution') {
      setEntityForm({ name: record.name || '' });
    } else if (type === 'vehicle') {
      setEntityForm({ plateNo: record.plate_no || '', vehicleType: vehicleTypeOptions.includes(record.vehicle_type) ? record.vehicle_type : '', seats: String(record.seats || '') });
    } else {
      setEntityForm({ username: record.username || '', email: record.email || '', password: '', roleIds: (record.role_ids || []).map(String), personId: record.person_id ? String(record.person_id) : '' });
    }
  }
  async function saveEntityEdit(event) {
    event.preventDefault();
    if (!editingRecord) return;
    setSavingEntity(true);
    setEntityMessage({ error: '', success: '' });
    const { type, id } = editingRecord;
    const payload = { ...entityForm };
    if (type === 'account') payload.roleIds = (entityForm.roleIds || []).map(Number);
    if (type === 'vehicle') {
      payload.seats = Number(entityForm.seats);
    }
    if (type === 'account') {
      payload.personId = entityForm.personId ? Number(entityForm.personId) : null;
      if (!payload.password) delete payload.password;
    }
    try {
      const response = await fetch(`/api/${type}s/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `更新失敗（${response.status}）`);
      setEditingRecord(null);
      setEntityMessage({ error: '', success: '資料已更新。' });
      await loadData({ quiet: true });
    } catch (editError) {
      setEntityMessage({ error: editError.message || '更新失敗，請稍後再試。', success: '' });
    } finally {
      setSavingEntity(false);
    }
  }
  async function toggleEntityStatus(type, record) {
    const isDisabled = record.status === 'disabled';
    const nextStatus = isDisabled ? (type === 'vehicle' ? 'available' : 'active') : 'disabled';
    const labels = { unit: '單位', person: '人員', vehicle: '車輛', account: '帳號', 'medical-institution': '醫療院所' };
    const label = type === 'vehicle' ? record.plate_no : type === 'account' ? record.username : record.name;
    const action = isDisabled ? '重新啟用' : '停用';
    if (!window.confirm(`確定要${action}${labels[type]}「${label}」嗎？${isDisabled ? '' : '歷史紀錄會保留。'}`)) return;
    setEntityMessage({ error: '', success: '' });
    try {
      const response = await fetch(`/api/${type}s/${record.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `${action}失敗（${response.status}）`);
      setEntityMessage({ error: '', success: `已${action}${labels[type]}：${label}` });
      await loadData({ quiet: true });
    } catch (statusError) {
      setEntityMessage({ error: statusError.message || `${action}失敗，請稍後再試。`, success: '' });
    }
  }
  async function cancelDispatch(dispatch) {
    setCancelingDispatchId(dispatch.id);
    setTripMessage({ error: '', success: '' });
    try {
      const response = await fetch(`/api/dispatches/${dispatch.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: '調度取消' }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `取消派車失敗（${response.status}）`);
      setTripMessage({ error: '', success: '已取消派車，案件重新回到待安排清單。' });
      setReassigningDispatchId(null);
      await loadData({ quiet: true });
    } catch (cancelError) {
      setTripMessage({ error: cancelError.message || '取消派車失敗，請稍後再試。', success: '' });
    } finally {
      setCancelingDispatchId(null);
    }
  }
  function openReassignForm(dispatch) {
    setReassigningDispatchId(dispatch.id);
    setReassignmentError('');
    setReassignmentSuccess('');
    setReassignmentForm({
      ...emptyDispatchForm,
      vehicleId: String(dispatch.vehicleId || ''),
      driverPersonId: String(dispatch.driverPersonId || ''),
      scheduledStartTime: toDateTimeInput(dispatch.scheduledStartTime),
      scheduledEndTime: toDateTimeInput(dispatch.scheduledEndTime),
      notes: dispatch.notes || '',
    });
  }
  async function submitReassignment(event, dispatch) {
    event.preventDefault();
    setReassignmentError('');
    setReassignmentSuccess('');
    if (new Date(reassignmentForm.scheduledEndTime) <= new Date(reassignmentForm.scheduledStartTime)) {
      setReassignmentError('重排後的還車時間必須晚於出車時間。');
      return;
    }
    try {
      const response = await fetch(`/api/dispatches/${dispatch.id}/reassign`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vehicleId: Number(reassignmentForm.vehicleId),
          driverPersonId: Number(reassignmentForm.driverPersonId),
          scheduledStartTime: `${reassignmentForm.scheduledStartTime.replace('T', ' ')}:00`,
          scheduledEndTime: `${reassignmentForm.scheduledEndTime.replace('T', ' ')}:00`,
          notes: reassignmentForm.notes.trim(),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `重排派車失敗（${response.status}）`);
      setReassignmentSuccess('已更新派車重排。');
      setReassigningDispatchId(null);
      setTripMessage({ error: '', success: '已完成派車重排。' });
      await loadData({ quiet: true });
    } catch (reassignmentErrorObject) {
      setReassignmentError(reassignmentErrorObject.message || '重排派車失敗，請稍後再試。');
    }
  }
  function openMileageDialog(dispatch, tripStatus) {
    setMileageDialog({ dispatchId: dispatch.id, tripStatus });
    setMileageValue(tripStatus === 'completed' && dispatch.startMileage != null ? String(dispatch.startMileage) : '');
    setMileageDialogError('');
  }
  async function submitMileageReading(event) {
    event.preventDefault();
    const reading = Number(mileageValue);
    if (!/^\d+$/.test(mileageValue) || !Number.isSafeInteger(reading)) {
      setMileageDialogError('請輸入有效的整數里程，且不得小於 0。');
      return;
    }
    const dispatch = dispatches.find((item) => Number(item.id) === Number(mileageDialog.dispatchId));
    if (!dispatch) {
      setMileageDialogError('找不到派車資料，請重新整理後再試。');
      return;
    }
    const succeeded = await updateTripStatus(dispatch, mileageDialog.tripStatus, reading);
    if (succeeded) setMileageDialog(null);
  }
  async function updateTripStatus(dispatch, tripStatus, mileage) {
    setTripMessage({ error: '', success: '' });
    setTripUpdatingId(dispatch.id);
    const isDeparture = tripStatus === 'in_progress';
    try {
      const response = await fetch(`/api/dispatches/${dispatch.id}/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tripStatus,
          ...(isDeparture ? { startMileage: mileage } : { endMileage: mileage }),
          eventType: isDeparture ? 'departed' : 'returned',
          message: isDeparture ? '車輛已出發' : '車輛已歸還',
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `行程更新失敗（${response.status}）`);
      setTripMessage({ error: '', success: isDeparture ? '已記錄出車，行程開始。' : '已記錄還車，行程完成。' });
      await loadData({ quiet: true });
      return true;
    } catch (tripError) {
      setTripMessage({ error: tripError.message || '行程更新失敗，請稍後再試。', success: '' });
      setMileageDialogError(tripError.message || '行程更新失敗，請檢查里程讀數後再試。');
      return false;
    } finally {
      setTripUpdatingId(null);
    }
  }
  const roleCodes = authUser?.roleCodes || (authUser?.roleCode ? [authUser.roleCode] : []);
  const hasRole = (...codes) => codes.some((code) => roleCodes.includes(code));
  const isAdmin = hasRole('admin');
  const canOperateFleet = hasRole('admin', 'administrative_admin', 'dispatcher');
  const canExecuteTrips = hasRole('admin', 'administrative_admin', 'dispatcher', 'driver');
  const rolePages = { admin: navigation.map((item) => item.id), administrative_admin: ['overview','master-data','master-data-2','requests','dispatches','dispatch-history','trips','driver-records','reports'], dispatcher: ['overview','requests','dispatches','dispatch-history','trips','driver-records','reports'], driver: ['overview','dispatches','trips','driver-records'] };
  const visiblePageIds = new Set(roleCodes.flatMap((role) => rolePages[role] || []));
  const visibleNavigation = navigation.filter((item) => visiblePageIds.has(item.id));
  const canManageMasterData = hasRole('admin', 'administrative_admin');
  const pageTitle = navigation.find((item) => item.id === activePage)?.label || '車隊管理';
  const activeUnits = units.filter((unit) => unit.status === 'active');
  const bookingUnits = activeUnits;
  const activePersons = persons.filter((person) => person.status === 'active');
  const availableVehicles = vehicles.filter((vehicle) => vehicle.status === 'available');
  const activeDrivers = activePersons;
  const filteredUnits = units.filter((unit) => `${unit.name}`.toLowerCase().includes(search.toLowerCase()));
  const filteredPersons = persons.filter((person) => `${person.name}`.toLowerCase().includes(search.toLowerCase()));
  const filteredVehicles = vehicles.filter((vehicle) => `${vehicle.plate_no} ${vehicle.vehicle_type}`.toLowerCase().includes(search.toLowerCase()));
  const filteredInstitutions = medicalInstitutions.filter((item) => item.name.toLowerCase().includes(search.toLowerCase()));
  const waitingRequests = requests.filter((request) => ['submitted', 'pending', 'needs_correction', 'pending_correction', 'cancellation_requested'].includes(request.status));
  const activeTrips = dispatches.filter((dispatch) => ['assigned', 'in_progress'].includes(dispatch.tripStatus || dispatch.dispatchStatus));
  const completedTrips = dispatches.filter((dispatch) => (dispatch.tripStatus || dispatch.dispatchStatus) === 'completed');
  const requestsById = new Map(requests.map((request) => [Number(request.id), request]));
  const dispatchedRequestIds = new Set(dispatches.map((dispatch) => Number(dispatch.requestId)));
  const pendingDispatchRequests = requests.filter((request) => ['submitted', 'pending'].includes(request.status) && !dispatchedRequestIds.has(Number(request.id)));
  const filteredPendingDispatchRequests = pendingDispatchRequests.filter((request) => {
    const text = `${request.requestNo} ${request.unit_name || ''} ${request.purpose} ${request.destination}`.toLowerCase();
    return text.includes(search.toLowerCase());
  });
  const filteredRequests = requests.filter((request) => {
    const text = `${request.requestNo} ${request.unit_name || request.unitName || ''} ${request.purpose} ${request.destination}`.toLowerCase();
    return text.includes(search.toLowerCase());
  });
  const filteredDispatches = dispatches.filter((dispatch) => {
    const text = `${dispatch.request_no || ''} ${dispatch.plate_no || ''} ${dispatch.driver_name || ''}`.toLowerCase();
    return text.includes(search.toLowerCase());
  });
  const calendarDates = getCalendarDates(calendarDate, calendarView);
  const calendarRange = getCalendarRange(calendarDates);
  const calendarDispatches = selectCalendarDispatches(dispatches, requestsById, calendarRange, search);
  const calendarResources = buildCalendarResources(calendarResourceMode, vehicles, persons, calendarDispatches);
  const calendarPeriodLabel = calendarView === 'week'
    ? `${calendarDateLabel(calendarDates[0], { year: 'numeric' })} – ${calendarDateLabel(calendarDates[6], { year: 'numeric' })}`
    : calendarDateLabel(calendarDates[0], { year: 'numeric', weekday: 'long' });
  const filteredDispatchAuditLogs = auditLogs
    .filter((audit) => audit.entityType === 'dispatch')
    .filter((audit) => `${audit.entityId} ${audit.action} ${audit.actor} ${audit.details} ${audit.notes || ''}`.toLowerCase().includes(search.toLowerCase()));
  const filteredCompletedTrips = completedTrips.filter((dispatch) => {
    const request = requestsById.get(Number(dispatch.requestId));
    const text = `${dispatch.request_no || ''} ${dispatch.plate_no || ''} ${dispatch.driver_name || ''} ${request?.unit_name || ''} ${request?.departureLocation || ''} ${request?.destination || ''} ${request?.purpose || ''}`.toLowerCase();
    return text.includes(search.toLowerCase());
  });
  const filteredRoles = roles.filter((role) => `${role.name} ${role.description || ''}`.toLowerCase().includes(search.toLowerCase()));
  const filteredAccounts = accounts.filter((account) => `${account.username} ${account.email || ''} ${(account.role_names || []).join(' ')} ${account.person_name || ''}`.toLowerCase().includes(search.toLowerCase()));
  const reportRows = requests
    .map((request) => {
      const matchingDispatch = dispatches.find((dispatch) => Number(dispatch.requestId) === Number(request.id));
      const reportDate = request.startTime || matchingDispatch?.scheduledStartTime || '';
      return {
        ...request,
        dispatch: matchingDispatch,
        reportDate,
        vehiclePlate: matchingDispatch?.plate_no || '—',
        driverName: matchingDispatch?.driver_name || request.created_by_name || '—',
      };
    })
    .filter((request) => {
      const targetDate = request.reportDate ? new Date(request.reportDate) : null;
      const fromDate = reportFilters.startDate ? new Date(`${reportFilters.startDate}T00:00:00`) : null;
      const toDate = reportFilters.endDate ? new Date(`${reportFilters.endDate}T23:59:59`) : null;
      if (fromDate && targetDate && targetDate < fromDate) return false;
      if (toDate && targetDate && targetDate > toDate) return false;
      if (reportFilters.unitId !== 'all' && String(request.unit_id ?? request.unitId) !== String(reportFilters.unitId)) return false;
      if (reportFilters.vehicleId !== 'all' && (!request.dispatch || String(request.dispatch.vehicleId) !== String(reportFilters.vehicleId))) return false;
      if (reportFilters.status !== 'all' && request.status !== reportFilters.status) return false;
      return true;
    });
  const reportStats = {
    total: reportRows.length,
    dispatched: reportRows.filter((request) => ['approved', 'assigned', 'in_progress', 'completed'].includes(request.status)).length,
    inProgress: reportRows.filter((request) => ['assigned', 'in_progress'].includes(request.status)).length,
    completed: reportRows.filter((request) => request.status === 'completed').length,
  };
  const currentDate = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full' }).format(new Date());
  if (window.location.pathname === '/book') return <PublicBookingForm />;
  if (loading && !authUser) {
    return <main className="auth-shell"><section className="auth-panel"><span className="brand-mark"><CarFront size={22} /></span><p className="panel-kicker">FLEET OPERATIONS</p><h1>確認登入狀態</h1><p className="auth-subtitle">正在連線至公務車務系統…</p></section></main>;
  }
  if (!authUser) {
    return (
      <main className="auth-shell">
        <section className="auth-panel">
          <span className="brand-mark"><CarFront size={22} /></span>
          <p className="panel-kicker">FLEET OPERATIONS</p>
          <h1>機關帳號登入</h1>
          <p className="auth-subtitle">請使用系統管理者建立的帳號登入。</p>
          <form className="auth-form" onSubmit={submitLogin}>
            <label className="form-field">
              <span className="field-label">帳號</span>
              <input className="form-control" autoComplete="username" value={loginForm.username} onChange={(event) => setLoginForm((current) => ({ ...current, username: event.target.value }))} required />
            </label>
            <label className="form-field">
              <span className="field-label">密碼</span>
              <input className="form-control" type="password" autoComplete="current-password" value={loginForm.password} onChange={(event) => setLoginForm((current) => ({ ...current, password: event.target.value }))} required />
            </label>
            {loginMessage && <div className="form-error" role="alert"><CircleAlert size={16} />{loginMessage}</div>}
            {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
            <button className="primary-action" type="submit" disabled={loginPending}>
              {loginPending ? '登入中…' : '登入'}
            </button>
          </form>
          <p className="auth-footnote"><a href="/book">單位預約填寫表單（分享網址：/book）</a></p>
          <p className="auth-footnote">如尚未建立管理者帳號，請由系統主機執行初始設定。</p>
        </section>
      </main>
    );
  }
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#overview" onClick={() => setActivePage('overview')}>
          <span className="brand-mark"><CarFront size={22} strokeWidth={2.2} /></span>
          <span className="brand-copy"><strong>彰化老人養護中心</strong><small>cnhcar system</small></span>
        </a>
        <div className="sidebar-label">工作區</div>
        <nav className="main-nav" aria-label="主要導覽">
          {visibleNavigation.map(({ id, label, icon: Icon }) => (
            <button
              className={`nav-item ${activePage === id ? 'is-active' : ''}`}
              key={id}
              onClick={() => { setActivePage(id); setSearch(''); }}
              type="button"
            >
              <Icon size={18} strokeWidth={1.9} />
              <span>{label}</span>
              {id === 'requests' && waitingRequests.length > 0 && <span className="nav-count">{waitingRequests.length}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="api-health">
            <span className={`health-dot ${apiOnline ? 'is-online' : ''}`} />
            <span>{apiOnline ? '系統連線正常' : '等待系統連線'}</span>
          </div>
          <div className="sidebar-caption">公務車預約派遣管理系統</div>
        </div>
      </aside>
      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb-line"><span>車隊管理</span><ChevronRight size={14} /><strong>{pageTitle}</strong></div>
          <div className="topbar-actions">
            <span className="today-date">{currentDate}</span>
            <button className="icon-button" type="button" title="重新整理資料" aria-label="重新整理資料" onClick={() => loadData({ quiet: true })} disabled={refreshing}>
              <RefreshCw size={17} className={refreshing ? 'is-spinning' : ''} />
            </button>
            <span className="signed-in-user">{authUser.personName || authUser.username}</span>
            <button className="icon-button" type="button" title="登出" aria-label="登出" onClick={logout}><LogOut size={16} /></button>
          </div>
        </header>
        <div className="page-content">
          <section className="page-heading">
            <div>
              <p className="eyebrow">車隊營運中心 <span>／</span> {currentDate}</p>
              <h1>{activePage === 'overview' ? '早安，調度室' : pageTitle}</h1>
              <p className="page-subtitle">
                {activePage === 'overview'
                  ? '掌握今日用車需求與車隊執行情況。'
                  : activePage === 'master-data'
                    ? '維護派車單與車輛派遣所需的單位、人員及車籍資料。'
                    : activePage === 'master-data-2'
                      ? '維護 BOOK 表單使用的常用醫療院所。'
                    : '檢視並追蹤公務車預約派遣流程。'}
              </p>
            </div>
            {activePage !== 'overview' && (
              <div className="heading-actions">
                {activePage === 'trips' && (
                  <button className="icon-button print-action" type="button" title="列印行駛紀錄表" aria-label="列印行駛紀錄表" onClick={() => window.print()}>
                    <Printer size={17} />
                  </button>
                )}
                <label className="search-box">
                  <Search size={17} />
                  <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={activePage === 'master-data' ? '搜尋單位、人員或車輛' : activePage === 'master-data-2' ? '搜尋醫療院所' : activePage === 'dispatch-history' ? '搜尋派車單號、異動或操作人員' : '搜尋派車單號、單位或車輛'} />
                </label>
              </div>
            )}
          </section>
          {error && (
            <div className="alert-bar" role="alert">
              <CircleAlert size={18} />
              <span>{error}</span>
              <button type="button" onClick={() => loadData()} className="alert-retry">重新連線</button>
            </div>
          )}
          {activePage === 'overview' && (
            <>
              <section className="metric-grid" aria-label="車隊摘要">
                <Metric label="全部派車單" value={loading ? '—' : dashboard?.requestSummary?.total ?? requests.length} note="累計派車單" icon={CalendarDays} tone="tone-coral" />
                <Metric label="待處理派車單" value={loading ? '—' : waitingRequests.length} note="等待調度安排" icon={Clock3} tone="tone-yellow" trend={waitingRequests.length ? '需要留意' : ''} />
                <Metric label="執行中派車" value={loading ? '—' : activeTrips.length} note="已派車或行程中" icon={Truck} tone="tone-green" />
                <Metric label="可用車輛" value={loading ? '—' : dashboard?.availableVehicles ?? 0} note={`車輛總數 ${dashboard?.totalVehicles ?? 0} 輛`} icon={CarFront} tone="tone-blue" />
              </section>
              <section className="overview-grid">
                <div className="content-panel request-panel">
                  <div className="panel-heading">
                    <div><p className="panel-kicker">DISPATCH ORDER QUEUE</p><h2>待處理派車單</h2></div>
                    <button className="text-action" type="button" onClick={() => setActivePage('requests')}>查看全部 <ArrowUpRight size={15} /></button>
                  </div>
                  {loading ? <div className="loading-lines"><span /><span /><span /></div> : waitingRequests.length ? (
                    <div className="table-responsive">
                      <table className="data-table">
                        <thead><tr><th>案件 / 申請單位</th><th>用車時段</th><th>目的地</th><th>狀態</th></tr></thead>
                        <tbody>{waitingRequests.slice(0, 5).map((request) => (
                          <tr key={request.id}>
                            <td><strong className="primary-cell">{request.requestNo}</strong><span className="secondary-cell">{request.unit_name || request.unitName || '未提供單位'}</span></td>
                            <td>{formatDate(request.startTime)}</td>
                            <td className="route-cell">{request.destination}</td>
                            <td><StatusBadge status={request.status} /></td>
                          </tr>
                        ))}</tbody>
                      </table>
                    </div>
                  ) : <EmptyState title="目前沒有待處理預約" message="新的用車需求會出現在這裡。" />}
                </div>
                <aside className="content-panel fleet-panel">
                  <div className="panel-heading">
                    <div><p className="panel-kicker">FLEET STATUS</p><h2>車隊概況</h2></div>
                    <span className="panel-icon"><Activity size={18} /></span>
                  </div>
                  <div className="fleet-summary">
                    <div className="fleet-number">{loading ? '—' : dashboard?.totalVehicles ?? 0}<span>輛</span></div>
                    <div className="fleet-caption">登錄車輛</div>
                  </div>
                  <div className="fleet-breakdown">
                    <div className="fleet-row"><span><i className="fleet-key available-key" />可用</span><strong>{loading ? '—' : dashboard?.availableVehicles ?? 0}</strong></div>
                    <div className="fleet-row"><span><i className="fleet-key active-key" />派遣中</span><strong>{loading ? '—' : dashboard?.dispatchSummary?.active ?? activeTrips.length}</strong></div>
                    <div className="fleet-row"><span><i className="fleet-key unavailable-key" />行程已完成</span><strong>{loading ? '—' : completedTrips.length}</strong></div>
                  </div>
                  <div className="fleet-footer"><span>資料同步</span><span>{apiOnline ? <><Check size={14} /> 已連線</> : '尚未連線'}</span></div>
                </aside>
              </section>
              <section className="content-panel dispatch-panel">
                <div className="panel-heading">
                  <div><p className="panel-kicker">DISPATCH PLAN</p><h2>近期派車</h2></div>
                  <button className="text-action" type="button" onClick={() => setActivePage('dispatches')}>查看派車 <ArrowUpRight size={15} /></button>
                </div>
                {loading ? <div className="loading-lines"><span /><span /></div> : activeTrips.length ? (
                  <div className="dispatch-list">
                    {activeTrips.slice(0, 4).map((dispatch) => (
                      <article className="dispatch-row" key={dispatch.id}>
                        <div className="dispatch-time"><strong>{formatDate(dispatch.scheduledStartTime, { hour: '2-digit', minute: '2-digit' })}</strong><span>{formatDate(dispatch.scheduledStartTime, { year: undefined, hour: undefined, minute: undefined })}</span></div>
                        <div className="dispatch-main"><strong>{dispatch.request_no || `案件 #${dispatch.requestId}`}</strong><span>{dispatch.plate_no || '車輛待確認'} <i>·</i> {dispatch.driver_name || '駕駛待確認'}</span></div>
                        <StatusBadge status={dispatch.tripStatus || dispatch.dispatchStatus} />
                        <ArrowDownRight className="dispatch-tail" size={17} />
                      </article>
                    ))}
                  </div>
                ) : <EmptyState title="目前沒有進行中的派車" message="派車完成後，行程會顯示在這裡。" />}
              </section>
            </>
          )}
          {activePage === 'master-data' && canManageMasterData && (
            <>
            {entityMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{entityMessage.error}</div>}
            {entityMessage.success && <div className="success-bar" role="status"><Check size={16} />{entityMessage.success}</div>}
            <div className="master-data-grid">
              <section className="content-panel master-panel">
                <div className="panel-heading"><div><p className="panel-kicker">UNITS</p><h2>單位資料 <span className="heading-count">{filteredUnits.length}</span></h2></div><span className="panel-icon"><Building2 size={18} /></span></div>
                <form className="master-form" onSubmit={submitUnit}>
                  <label className="form-field"><span className="field-label">單位名稱 <b>*</b></span><input className="form-control" value={unitForm.name} onChange={(event) => { setUnitForm({ name: event.target.value }); setUnitMessage({ error: '', success: '' }); }} maxLength="100" required /></label>
                  {unitMessage.error && <div className="form-error" role="alert">{unitMessage.error}</div>}{unitMessage.success && <div className="success-bar" role="status">{unitMessage.success}</div>}
                  <button className="primary-action" type="submit" disabled={savingUnit}><Plus size={15} />{savingUnit ? '儲存中…' : '新增單位'}</button>
                </form>
                <div className="master-table-wrap">{filteredUnits.length ? <div className="table-responsive"><table className="data-table full-table"><thead><tr><th>單位名稱</th><th>狀態</th><th>操作</th></tr></thead><tbody>{filteredUnits.map((unit) => <tr key={unit.id}><td><strong className="primary-cell">{unit.name}</strong></td><td><StatusBadge status={unit.status === 'active' ? 'available' : 'disabled'} /></td><td className="master-actions"><button className="master-action-button" type="button" aria-label={`編輯單位 ${unit.name}`} onClick={() => openEntityEditor('unit', unit)}><Pencil size={14} /><span>{'\u7de8\u8f2f'}</span></button><button className="master-action-button" type="button" aria-label={`${unit.status === 'disabled' ? '啟用' : '停用'} 單位 ${unit.name}`} onClick={() => toggleEntityStatus('unit', unit)}><Power size={14} /><span>{unit.status === 'disabled' ? '\u555f\u7528' : '\u505c\u7528'}</span></button></td></tr>)}</tbody></table></div> : <EmptyState title={search ? '找不到符合的單位' : '尚無單位'} message="新增單位後會顯示在這裡。" />}</div>
              </section>
              <section className="content-panel master-panel">
                <div className="panel-heading"><div><p className="panel-kicker">PEOPLE</p><h2>人員資料 <span className="heading-count">{filteredPersons.length}</span></h2></div><span className="panel-icon"><UserRound size={18} /></span></div>
                <form className="master-form" onSubmit={submitPerson}>
                  <label className="form-field"><span className="field-label">姓名 <b>*</b></span><input className="form-control" value={personForm.name} onChange={(event) => { setPersonForm({ name: event.target.value }); setPersonMessage({ error: '', success: '' }); }} maxLength="80" required /></label>
                  {personMessage.error && <div className="form-error" role="alert">{personMessage.error}</div>}{personMessage.success && <div className="success-bar" role="status">{personMessage.success}</div>}
                  <button className="primary-action" type="submit" disabled={savingPerson}><Plus size={15} />{savingPerson ? '儲存中…' : '新增人員'}</button>
                </form>
                <div className="master-table-wrap">{filteredPersons.length ? <div className="table-responsive"><table className="data-table full-table"><thead><tr><th>姓名</th><th>狀態</th><th>操作</th></tr></thead><tbody>{filteredPersons.map((person) => <tr key={person.id}><td><strong className="primary-cell">{person.name}</strong></td><td><StatusBadge status={person.status === 'active' ? 'available' : 'disabled'} /></td><td className="master-actions"><button className="master-action-button" type="button" aria-label={`編輯人員 ${person.name}`} onClick={() => openEntityEditor('person', person)}><Pencil size={14} /><span>{'\u7de8\u8f2f'}</span></button><button className="master-action-button" type="button" aria-label={`${person.status === 'disabled' ? '啟用' : '停用'} 人員 ${person.name}`} onClick={() => toggleEntityStatus('person', person)}><Power size={14} /><span>{person.status === 'disabled' ? '\u555f\u7528' : '\u505c\u7528'}</span></button></td></tr>)}</tbody></table></div> : <EmptyState title={search ? '找不到符合的人員' : '尚無人員'} message="新增人員後會顯示在這裡。" />}</div>
              </section>
              <section className="content-panel master-panel vehicle-panel">
                <div className="panel-heading">
                  <div><p className="panel-kicker">FLEET VEHICLES</p><h2>車輛資料 <span className="heading-count">{filteredVehicles.length}</span></h2></div>
                  <span className="panel-icon"><CarFront size={18} /></span>
                </div>
                <form className="master-form vehicle-form" onSubmit={submitVehicle}>
                  <label className="form-field">
                    <span className="field-label">{'\u8eca\u724c\u865f\u78bc'} <b>*</b></span>
                    <input className="form-control" name="plateNo" value={vehicleForm.plateNo} onChange={(event) => { setVehicleForm((current) => ({ ...current, plateNo: event.target.value })); setVehicleMessage({ error: '', success: '' }); }} placeholder={'\u4f8b\u5982\uff1aABC-1234'} maxLength="20" required />
                  </label>
                  <label className="form-field">
                    <span className="field-label">{'\u8eca\u7a2e'} <b>*</b></span>
                    <select className="form-select" value={vehicleForm.vehicleType} onChange={(event) => setVehicleForm((current) => ({ ...current, vehicleType: event.target.value }))} required>
                      <option value="">請選擇車種</option>{vehicleTypeOptions.map((type) => <option key={type} value={type}>{type}</option>)}
                    </select>
                  </label>
                  <label className="form-field">
                    <span className="field-label">{'\u5ea7\u4f4d\u6578'} <b>*</b></span>
                    <input className="form-control" type="number" name="seats" value={vehicleForm.seats} onChange={(event) => setVehicleForm((current) => ({ ...current, seats: event.target.value }))} min="1" max="100" required />
                  </label>
                  {vehicleMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{vehicleMessage.error}</div>}
                  {vehicleMessage.success && <div className="success-bar" role="status"><Check size={16} />{vehicleMessage.success}</div>}
                  <button className="primary-action" type="submit" disabled={savingVehicle}><Plus size={15} />{savingVehicle ? '\u5132\u5b58\u4e2d\u2026' : '\u65b0\u589e\u8eca\u8f1b'}</button>
                </form>
                {vehicles.some((vehicle) => !vehicleTypeOptions.includes(vehicle.vehicle_type)) && <div className="form-notice">有既有車輛尚未分類到新車種，請逐筆編輯車輛並選擇七種車種之一。</div>}
                <div className="master-table-wrap">
                  {filteredVehicles.length ? (
                    <div className="table-responsive"><table className="data-table full-table">
                      <thead><tr><th>{'\u8eca\u724c\u865f\u78bc'}</th><th>{'\u8eca\u7a2e'}</th><th>{'\u5ea7\u4f4d\u6578'}</th><th>{'\u72c0\u614b'}</th><th>{'\u64cd\u4f5c'}</th></tr></thead>
                      <tbody>{filteredVehicles.map((vehicle) => <tr key={vehicle.id}>
                        <td><strong className="primary-cell">{vehicle.plate_no}</strong></td>
                        <td>{vehicleTypeOptions.includes(vehicle.vehicle_type) ? vehicle.vehicle_type : '待重新分類'}</td>
                        <td>{vehicle.seats} 人</td>
                        <td><StatusBadge status={vehicle.status} /></td>
                        <td className="master-actions">
                          <button className="master-action-button" type="button" title="編輯車輛" aria-label={`編輯車輛 ${vehicle.plate_no}`} onClick={() => openEntityEditor('vehicle', vehicle)}><Pencil size={14} /><span>{'\u7de8\u8f2f'}</span></button>
                          <button className="master-action-button" type="button" title={vehicle.status === 'disabled' ? '啟用車輛' : '停用車輛'} aria-label={`${vehicle.status === 'disabled' ? '啟用' : '停用'}車輛 ${vehicle.plate_no}`} onClick={() => toggleEntityStatus('vehicle', vehicle)}><Power size={14} /><span>{vehicle.status === 'disabled' ? '\u555f\u7528' : '\u505c\u7528'}</span></button>
                        </td>
                      </tr>)}</tbody>
                    </table></div>
                  ) : <EmptyState title={search ? '找不到符合的車輛' : '尚未建立車輛'} message={search ? '請換一組搜尋文字。' : '新增車輛後即可供後續調度使用。'} />}
                </div>
              </section>
              {isAdmin && <section className="content-panel master-panel account-panel">
                <div className="panel-heading">
                  <div><p className="panel-kicker">SYSTEM ACCOUNTS</p><h2>帳號與角色 <span className="heading-count">{filteredAccounts.length}</span></h2></div>
                  <span className="panel-icon"><UserRound size={18} /></span>
                </div>
                {!roles.length && <div className="form-notice">系統目前尚無角色資料，請先確認權限設定。</div>}
                <form className="master-form account-form" onSubmit={submitAccount}>
                  <label className="form-field">
                    <span className="field-label">帳號名稱 <b>*</b></span>
                    <input className="form-control" value={accountForm.username} onChange={(event) => setAccountForm((current) => ({ ...current, username: event.target.value }))} placeholder="例如：admin01" maxLength="60" required />
                  </label>
                  <label className="form-field">
                    <span className="field-label">電子郵件 <b>*</b></span>
                    <input className="form-control" type="email" value={accountForm.email} onChange={(event) => setAccountForm((current) => ({ ...current, email: event.target.value }))} placeholder="user@example.com" maxLength="120" required />
                  </label>
                  <label className="form-field">
                    <span className="field-label">初始密碼 <b>*</b></span>
                    <input className="form-control" type="password" autoComplete="new-password" value={accountForm.password} onChange={(event) => setAccountForm((current) => ({ ...current, password: event.target.value }))} minLength="12" maxLength="128" required />
                  </label>
                  <fieldset className="form-field"><legend className="field-label">角色 <b>*</b></legend><div className="master-options">{roles.map((role) => <label className="check-option" key={role.id}><input type="checkbox" checked={accountForm.roleIds.includes(String(role.id))} onChange={(event) => setAccountForm((current) => ({ ...current, roleIds: event.target.checked ? [...current.roleIds, String(role.id)] : current.roleIds.filter((id) => id !== String(role.id)) }))} /><span>{role.name}</span></label>)}</div></fieldset>
                  <label className="form-field">
                    <span className="field-label">關聯人員 <b>*</b></span>
                    <select className="form-select" value={accountForm.personId} onChange={(event) => setAccountForm((current) => ({ ...current, personId: event.target.value }))} disabled={!persons.length}>
                      <option value="">請選擇人員</option>
                      {activePersons.map((person) => <option key={person.id} value={person.id}>{person.name} · {person.unit_name || '未分類'}</option>)}
                    </select>
                  </label>
                  <label className="form-field">
                    <span className="field-label">帳號狀態</span>
                    <select className="form-select" value={accountForm.status} onChange={(event) => setAccountForm((current) => ({ ...current, status: event.target.value }))}>
                      <option value="active">啟用</option>
                      <option value="disabled">停用</option>
                    </select>
                  </label>
                  {accountMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{accountMessage.error}</div>}
                  {accountMessage.success && <div className="success-bar" role="status"><Check size={16} />{accountMessage.success}</div>}
                  <button className="primary-action" type="submit" disabled={savingAccount || !roles.length || !accountForm.roleIds.length || (accountForm.roleIds.some((id) => roles.find((role) => String(role.id) === id)?.code === 'driver') && !accountForm.personId)}><Plus size={15} />{savingAccount ? '新增中…' : '新增帳號'}</button>
                </form>
                <div className="user-management-grid">
                  <div className="role-block">
                    <h3>角色列表</h3>
                    {filteredRoles.length ? (
                      <div className="tag-list">
                        {filteredRoles.map((role) => (
                          <span key={role.id} className="role-tag">{role.name}</span>
                        ))}
                      </div>
                    ) : <EmptyState title={search ? '找不到角色' : '尚未建立角色'} message={search ? '請換一組搜尋文字。' : '此系統預設角色會在資料庫初始化時建立。'} />}
                  </div>
                  <div className="role-block">
                    <h3>帳號列表</h3>
                    {filteredAccounts.length ? (
                      <div className="account-list">
                        {filteredAccounts.map((account) => (
                          <div key={account.id} className="account-row">
                            <div>
                              <strong>{account.username}</strong>
                              <span>{account.email}</span>
                            </div>
                            <div className="account-meta">
                              <span>{account.role_name || '未指派角色'}</span>
                              <span>{account.person_name || '未綁定人員'}</span>
                            </div>
                            <StatusBadge status={account.status === 'active' ? 'available' : 'disabled'} />
                            <div className="master-actions">
                              <button className="master-action-button" type="button" title="編輯帳號" aria-label={`編輯帳號 ${account.username}`} onClick={() => openEntityEditor('account', account)}><Pencil size={14} /><span>{'\u7de8\u8f2f'}</span></button>
                              <button className="master-action-button" type="button" title={account.status === 'disabled' ? '啟用帳號' : '停用帳號'} aria-label={`${account.status === 'disabled' ? '啟用' : '停用'}帳號 ${account.username}`} onClick={() => toggleEntityStatus('account', account)}><Power size={14} /><span>{account.status === 'disabled' ? '\u555f\u7528' : '\u505c\u7528'}</span></button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : <EmptyState title={search ? '找不到帳號' : '尚未建立帳號'} message={search ? '請換一組搜尋文字。' : '新增人員和角色後，即可建立帳號。'} />}
                  </div>
                </div>
              </section>}
            </div>
            </>
          )}
          {activePage === 'master-data-2' && canManageMasterData && (
            <>
              {institutionMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{institutionMessage.error}</div>}
              {institutionMessage.success && <div className="success-bar" role="status"><Check size={16} />{institutionMessage.success}</div>}
              <section className="content-panel master-panel">
                <div className="panel-heading"><div><p className="panel-kicker">MEDICAL INSTITUTIONS</p><h2>常用醫療院所 <span className="heading-count">{filteredInstitutions.length}</span></h2></div><span className="panel-icon"><Building2 size={18} /></span></div>
                <form className="master-form" onSubmit={submitInstitution}>
                  <label className="form-field"><span className="field-label">院所名稱 <b>*</b></span><input className="form-control" value={institutionForm.name} onChange={(event) => { setInstitutionForm({ name: event.target.value }); setInstitutionMessage({ error: '', success: '' }); }} maxLength="120" required /></label>
                  <button className="primary-action" type="submit" disabled={savingInstitution}><Plus size={15} />{savingInstitution ? '儲存中…' : '新增醫療院所'}</button>
                </form>
                <div className="master-table-wrap">{filteredInstitutions.length ? <div className="table-responsive"><table className="data-table full-table"><thead><tr><th>院所名稱</th><th>狀態</th><th>操作</th></tr></thead><tbody>{filteredInstitutions.map((institution) => <tr key={institution.id}><td><strong className="primary-cell">{institution.name}</strong></td><td><StatusBadge status={institution.status === 'active' ? 'available' : 'disabled'} /></td><td className="master-actions"><button className="master-action-button" type="button" aria-label={`編輯醫療院所 ${institution.name}`} onClick={() => openEntityEditor('medical-institution', institution)}><Pencil size={14} /><span>編輯</span></button><button className="master-action-button" type="button" aria-label={`${institution.status === 'disabled' ? '啟用' : '停用'}醫療院所 ${institution.name}`} onClick={() => toggleInstitutionStatus(institution)}><Power size={14} /><span>{institution.status === 'disabled' ? '啟用' : '停用'}</span></button></td></tr>)}</tbody></table></div> : <EmptyState title={search ? '找不到醫療院所' : '尚無醫療院所'} message="新增院所後，申請人即可在 BOOK 表單中選取。" />}</div>
              </section>
            </>
          )}
          {activePage === 'driver-records' && (
            <section className="content-panel booking-panel">
              <div className="panel-heading"><div><p className="panel-kicker">DRIVER AVAILABILITY</p><h2>駕駛請假與加班</h2><p>僅核准的請假會影響調度；核准加班列入統計。</p></div></div>
              <form className="booking-form" onSubmit={submitDriverRecord}>
                <div className="form-grid">
                  <label className="form-field"><span className="field-label">申請項目</span><select className="form-select" value={driverRecordForm.type} onChange={(e) => setDriverRecordForm((v) => ({ ...v, type: e.target.value }))}><option value="leave">請假</option><option value="overtime">加班</option></select></label>
                  {canOperateFleet && <label className="form-field"><span className="field-label">駕駛</span><select className="form-select" value={driverRecordForm.driverPersonId} onChange={(e) => setDriverRecordForm((v) => ({ ...v, driverPersonId: e.target.value }))} required><option value="">選擇駕駛</option>{activeDrivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}</select></label>}
                  {driverRecordForm.type === 'leave' ? <><label className="form-field"><span className="field-label">開始日期</span><input className="form-control" type="date" value={driverRecordForm.startDate} onChange={(e) => setDriverRecordForm((v) => ({ ...v, startDate: e.target.value }))} required /></label><label className="form-field"><span className="field-label">結束日期</span><input className="form-control" type="date" value={driverRecordForm.endDate} onChange={(e) => setDriverRecordForm((v) => ({ ...v, endDate: e.target.value }))} required /></label></> : <><label className="form-field"><span className="field-label">日期</span><input className="form-control" type="date" value={driverRecordForm.workDate} onChange={(e) => setDriverRecordForm((v) => ({ ...v, workDate: e.target.value }))} required /></label><label className="form-field"><span className="field-label">開始時間</span><input className="form-control" type="datetime-local" value={driverRecordForm.startTime} onChange={(e) => setDriverRecordForm((v) => ({ ...v, startTime: e.target.value }))} required /></label><label className="form-field"><span className="field-label">結束時間</span><input className="form-control" type="datetime-local" value={driverRecordForm.endTime} onChange={(e) => setDriverRecordForm((v) => ({ ...v, endTime: e.target.value }))} required /></label><label className="form-field"><span className="field-label">加班時數</span><input className="form-control" type="number" min="0.1" step="0.1" value={driverRecordForm.hours} onChange={(e) => setDriverRecordForm((v) => ({ ...v, hours: e.target.value }))} required /></label></>}
                  <label className="form-field form-field-wide"><span className="field-label">原因</span><input className="form-control" value={driverRecordForm.reason} onChange={(e) => setDriverRecordForm((v) => ({ ...v, reason: e.target.value }))} required /></label>
                </div><button className="primary-action" type="submit">送出申請</button>
              </form>
              <h3>請假紀錄</h3><div className="table-responsive"><table className="data-table full-table"><thead><tr><th>駕駛</th><th>期間</th><th>原因</th><th>狀態</th>{canOperateFleet && <th>處理</th>}</tr></thead><tbody>{driverLeaves.map((row) => <tr key={row.id}><td>{row.driver_name}</td><td>{row.start_date?.slice(0,10)} 至 {row.end_date?.slice(0,10)}</td><td>{row.reason}</td><td>{row.status}</td>{canOperateFleet && <td>{row.status === 'pending' && <><button type="button" onClick={() => reviewDriverRecord('leaves',row.id,'approved')}>核准</button> <button type="button" onClick={() => reviewDriverRecord('leaves',row.id,'rejected')}>退回</button></>}</td>}</tr>)}</tbody></table></div>
              <h3>加班紀錄</h3><div className="table-responsive"><table className="data-table full-table"><thead><tr><th>駕駛</th><th>日期</th><th>時數</th><th>原因</th><th>狀態</th>{canOperateFleet && <th>處理</th>}</tr></thead><tbody>{driverOvertime.map((row) => <tr key={row.id}><td>{row.driver_name}</td><td>{row.work_date?.slice(0,10)}</td><td>{row.hours}</td><td>{row.reason}</td><td>{row.status}</td>{canOperateFleet && <td>{row.status === 'pending' && <><button type="button" onClick={() => reviewDriverRecord('overtime',row.id,'approved')}>核准</button> <button type="button" onClick={() => reviewDriverRecord('overtime',row.id,'rejected')}>退回</button></>}</td>}</tr>)}</tbody></table></div>
            </section>
          )}
          {activePage === 'reports' && canOperateFleet && (
            <section className="content-panel reports-panel">
              <div className="panel-heading">
                <div><p className="panel-kicker">OPERATIONS REPORT</p><h2>營運報表與篩選</h2></div>
              </div>
              <div className="report-filters">
                <label className="form-field">
                  <span className="field-label">起始日期</span>
                  <input className="form-control" type="date" value={reportFilters.startDate} onChange={(event) => setReportFilters((current) => ({ ...current, startDate: event.target.value }))} />
                </label>
                <label className="form-field">
                  <span className="field-label">結束日期</span>
                  <input className="form-control" type="date" value={reportFilters.endDate} onChange={(event) => setReportFilters((current) => ({ ...current, endDate: event.target.value }))} />
                </label>
                <label className="form-field">
                  <span className="field-label">單位</span>
                  <select className="form-select" value={reportFilters.unitId} onChange={(event) => setReportFilters((current) => ({ ...current, unitId: event.target.value }))}>
                    <option value="all">全部單位</option>
                    {units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                  </select>
                </label>
                <label className="form-field">
                  <span className="field-label">車輛</span>
                  <select className="form-select" value={reportFilters.vehicleId} onChange={(event) => setReportFilters((current) => ({ ...current, vehicleId: event.target.value }))}>
                    <option value="all">全部車輛</option>
                    {vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate_no}</option>)}
                  </select>
                </label>
                <label className="form-field">
                  <span className="field-label">案件狀態</span>
                  <select className="form-select" value={reportFilters.status} onChange={(event) => setReportFilters((current) => ({ ...current, status: event.target.value }))}>
                    <option value="all">全部狀態</option>
                    {Object.entries(statusLabels).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="report-metrics">
                <Metric label="總案件" value={reportStats.total} note="依篩選條件統計" icon={CalendarDays} tone="tone-coral" />
                <Metric label="已派車" value={reportStats.dispatched} note="已安排或執行中" icon={Truck} tone="tone-green" />
                <Metric label="執行中" value={reportStats.inProgress} note="已出發／進行中" icon={Clock3} tone="tone-yellow" />
                <Metric label="已完成" value={reportStats.completed} note="行程已結束" icon={Check} tone="tone-blue" />
              </div>
              {reportRows.length ? (
                <div className="table-responsive">
                  <table className="data-table full-table report-table">
                    <thead>
                      <tr>
                        <th>案件編號</th>
                        <th>單位</th>
                        <th>預約日期</th>
                        <th>車輛</th>
                        <th>駕駛</th>
                        <th>路線</th>
                        <th>狀態</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reportRows.map((request) => (
                        <tr key={request.id}>
                          <td><strong className="primary-cell">{request.requestNo}</strong><span className="secondary-cell">{request.bookingType === 'self_drive' ? '自駕' : '機關派駕'}</span></td>
                          <td>{request.unit_name || '—'}</td>
                          <td>{formatDate(request.reportDate)}</td>
                          <td>{request.vehiclePlate}</td>
                          <td>{request.driverName}</td>
                          <td className="route-cell trip-route-cell">{request.departureLocation} <ChevronRight size={13} /> {request.destination}</td>
                          <td><StatusBadge status={request.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState title="目前沒有符合條件的報表資料" message="請調整日期、單位或車輛篩選條件後再試一次。" />
              )}
            </section>
          )}
          {activePage === 'dispatch-history' && canOperateFleet && (
            <section className="content-panel full-panel audit-panel">
              <div className="panel-heading">
                <div><p className="panel-kicker">DISPATCH AUDIT TRAIL</p><h2>派車異動歷程 <span className="heading-count">{filteredDispatchAuditLogs.length}</span></h2></div>
                <span className="panel-icon"><History size={18} /></span>
              </div>
              {loading ? <div className="loading-lines"><span /><span /></div> : filteredDispatchAuditLogs.length ? (
                <div className="table-responsive">
                  <table className="data-table full-table audit-table">
                    <thead><tr><th>異動時間</th><th>派車編號</th><th>異動類型</th><th>操作人員</th><th>異動內容</th></tr></thead>
                    <tbody>{filteredDispatchAuditLogs.map((audit) => (
                      <tr key={audit.id}>
                        <td>{formatDate(audit.createdAt, { year: 'numeric' })}</td>
                        <td><strong className="primary-cell">派車 #{audit.entityId}</strong></td>
                        <td><span className={`audit-action-badge ${audit.action === 'cancel' ? 'is-cancel' : 'is-reassign'}`}>{audit.action === 'cancel' ? '取消派車' : audit.action === 'reassign' ? '重排派車' : audit.action}</span></td>
                        <td>{audit.actor}</td>
                        <td className="audit-details-cell">{formatAuditDetails(audit)}{audit.notes && <span className="secondary-cell">備註：{audit.notes}</span>}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              ) : <EmptyState title={search ? '找不到符合的派車異動' : '目前沒有派車異動紀錄'} message={search ? '請換一組搜尋文字。' : '取消或重排派車後，系統會在這裡留下紀錄。'} />}
            </section>
          )}
          {activePage === 'requests' && (
            <>
              <section className="content-panel full-panel request-list-panel">
                <div className="panel-heading"><div><p className="panel-kicker">DISPATCH ORDERS</p><h2>派車單 <span className="heading-count">{filteredRequests.length}</span></h2></div></div>
                {loading ? <div className="loading-lines"><span /><span /><span /></div> : filteredRequests.length ? (
                  <div className="table-responsive"><table className="data-table full-table">
                    <thead><tr><th>派車單號 / 單位</th><th>申請人</th><th>用車時間</th><th>類別 / 目的地</th><th>車種與趟次</th><th>狀態</th><th>操作</th></tr></thead>
                    <tbody>{filteredRequests.map((request) => <tr key={request.id}>
                      <td><strong className="primary-cell">{request.requestNo}</strong><span className="secondary-cell">{request.correctionReason || request.correction_reason || request.cancellation_reason || request.unit_name || request.unitName || '未提供單位'}</span></td>
                      <td>{request.created_by_name || '—'}{request.bookingType === 'self_drive' && <span className="secondary-cell">駕駛：{request.selfDriveDriverName || request.self_drive_driver_name}</span>}</td>
                      <td>{formatDate(request.startTime)}<span className="secondary-cell">至 {formatDate(request.endTime)}</span></td>
                      <td>{bookingCategoryLabels[request.requestCategory || request.request_category] || request.purpose || '—'}<span className="secondary-cell">{request.destination || '—'}{request.residentName || request.resident_name ? ` · ${request.residentName || request.resident_name}` : ''}{request.paymentType || request.payment_type ? ` · ${({ public: '公費', private: '自費' })[request.paymentType || request.payment_type]}` : ''}{request.hasInfectiousDisease || request.has_infectious_disease ? ' · 傳染病' : ''}</span></td>
                      <td>{request.requestedVehicleType || request.requested_vehicle_type || '—'}<span className="secondary-cell">{request.tripType === 'round_trip' || request.trip_type === 'round_trip' ? '來回' : '單趟'} · {request.bookingType === 'self_drive' ? '自駕' : '派駕'} · {request.passengerCount || request.passenger_count || 1}人</span></td>
                      <td><StatusBadge status={request.status} /></td>
                      <td><div className="dispatch-inline-actions">
                        {canOperateFleet && ['submitted', 'pending'].includes(request.status) && <button className="trip-action-button" type="button" onClick={() => { const reason = window.prompt('請填寫退回補正原因'); if (reason?.trim()) requestAction(request, 'status', { status: 'pending_correction', correctionReason: reason }); }}>退回補正</button>}
                        {false && ['submitted', 'pending', 'pending_correction', 'approved', 'assigned'].includes(request.status) && <button className="trip-action-button return-action" type="button" onClick={() => { const reason = window.prompt('請填寫取消原因'); if (reason?.trim()) requestAction(request, 'cancel', { reason }); }}>取消</button>}
                        {request.status === 'cancellation_requested' && canOperateFleet && <><button className="trip-action-button" type="button" onClick={() => { const reason = window.prompt('審核說明（同意）'); if (reason?.trim()) requestAction(request, 'review', { decision: 'approve', reason }); }}>同意取消</button><button className="trip-action-button return-action" type="button" onClick={() => { const reason = window.prompt('請填寫不同意原因'); if (reason?.trim()) requestAction(request, 'review', { decision: 'reject', reason }); }}>不同意</button></>}
                      </div></td>
                    </tr>)}</tbody>
                  </table></div>
                ) : <EmptyState title="找不到派車單" message={search ? '試試其他搜尋文字。' : '目前尚無派車單；申請人可透過 BOOK 表單送出。'} />}
              </section>
            </>
          )}
          {activePage === 'dispatches' && (
            <>
              {dispatchSuccess && <div className="success-bar" role="status"><Check size={17} />{dispatchSuccess}</div>}
              {tripMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{tripMessage.error}</div>}
              {tripMessage.success && <div className="success-bar" role="status"><Check size={17} />{tripMessage.success}</div>}
              {canOperateFleet && <section className="content-panel booking-panel"><div className="panel-heading"><div><p className="panel-kicker">LINKED EXECUTION</p><h2>建立共乘執行單</h2><p>分別選擇去程與回程預約，可讓不同乘客在兩個方向各自關聯。</p></div></div><form className="booking-form" onSubmit={submitExecution}><div className="form-grid"><label className="form-field"><span className="field-label">車輛</span><select className="form-select" value={executionForm.vehicleId} onChange={(e) => setExecutionForm((v) => ({ ...v, vehicleId: e.target.value }))} required><option value="">選擇車輛</option>{availableVehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate_no}（{vehicle.seats}人）</option>)}</select></label><label className="form-field"><span className="field-label">駕駛</span><select className="form-select" value={executionForm.driverPersonId} onChange={(e) => setExecutionForm((v) => ({ ...v, driverPersonId: e.target.value }))} required><option value="">選擇駕駛</option>{activeDrivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}</select></label>{[['outbound','去程','outboundIds'],['return','回程','returnIds']].map(([direction,label,key]) => <fieldset className="form-field form-field-wide" key={direction}><legend>{label}可共乘預約</legend>{requests.filter((request) => ['submitted','pending'].includes(request.status)).flatMap((request) => (request.legs || []).filter((leg) => leg.legType === direction).map((leg) => <label key={leg.id} style={{ display: 'inline-flex', gap: 8, margin: '6px 14px 6px 0' }}><input type="checkbox" checked={executionForm[key].includes(String(leg.id))} onChange={(event) => setExecutionForm((v) => ({ ...v, [key]: event.target.checked ? [...v[key], String(leg.id)] : v[key].filter((id) => id !== String(leg.id)) }))} />{request.requestNo}・{request.created_by_name}・{leg.departureLocation}→{leg.destination}</label>))}</fieldset>)}{[['outboundStart','去程開始'],['outboundEnd','去程結束'],['returnStart','回程開始'],['returnEnd','回程結束']].map(([key,label]) => <label className="form-field" key={key}><span className="field-label">{label}</span><input className="form-control" type="datetime-local" value={executionForm[key]} onChange={(e) => setExecutionForm((v) => ({ ...v, [key]: e.target.value }))} required /></label>)}</div><button className="primary-action" type="submit">建立共乘執行單</button></form></section>}
              {canOperateFleet && <section className="content-panel full-panel pending-dispatch-panel">
                <div className="panel-heading">
                  <div><p className="panel-kicker">REQUEST QUEUE</p><h2>待安排案件 <span className="heading-count">{filteredPendingDispatchRequests.length}</span></h2></div>
                  <span className="panel-icon"><Clock3 size={18} /></span>
                </div>
                {loading ? <div className="loading-lines"><span /><span /><span /></div> : filteredPendingDispatchRequests.length ? (
                  <div className="dispatch-request-list">
                    {filteredPendingDispatchRequests.map((request) => {
                      const isExpanded = assigningRequestId === request.id;
                      const isSelfDrive = request.bookingType === 'self_drive';
                      const requestedVehicleType = request.requestedVehicleType || request.requested_vehicle_type;
                      const requestVehicles = requestedVehicleType ? availableVehicles.filter((vehicle) => vehicle.vehicle_type === requestedVehicleType) : availableVehicles;
                      return (
                        <article className="dispatch-request-item" key={request.id}>
                          <div className="dispatch-request-summary">
                            <div className="dispatch-request-info">
                              <strong>{request.requestNo}</strong>
                              <span>{request.unit_name || '未提供單位'} · {request.created_by_name || '申請人'} · {isSelfDrive ? `自駕（${request.selfDriveDriverName || request.self_drive_driver_name || '駕駛未填'}）` : '機關派駕'}</span>
                              <span>{bookingCategoryLabels[request.requestCategory || request.request_category] || request.purpose} · {request.requestedVehicleType || request.requested_vehicle_type || '車種未指定'} · {request.tripType === 'round_trip' || request.trip_type === 'round_trip' ? '來回' : '單趟'}{request.hasInfectiousDisease || request.has_infectious_disease ? ' · 傳染病' : ''}</span>
                              {(request.residentName || request.resident_name) && <span>{request.medicalInstitutionName || request.medical_institution_name || request.destination} · {request.residentName || request.resident_name} · {({ public: '公費', private: '自費' })[request.paymentType || request.payment_type] || ''}</span>}
                              <span>{formatDate(request.startTime)} 至 {formatDate(request.endTime)}</span>
                            </div>
                            <div className="dispatch-request-route"><strong>{request.destination || '目的地未提供'}</strong></div>
                            <StatusBadge status={request.status} />
                            <button className="primary-action" type="button" onClick={() => isExpanded ? setAssigningRequestId(null) : openDispatchForm(request)}>
                              {isExpanded ? <X size={15} /> : <Truck size={15} />}{isExpanded ? '取消' : '安排派車'}
                            </button>
                          </div>
                          {isExpanded && (
                            <form className="dispatch-assignment-form" onSubmit={(event) => submitDispatch(event, request)}>
                              {dispatchError && <div className="form-error" role="alert"><CircleAlert size={16} />{dispatchError}</div>}
                              {(!requestVehicles.length || (!isSelfDrive && !activeDrivers.length)) && (
                                <div className="form-notice">
                                  {!requestVehicles.length ? `目前沒有可用的${requestedVehicleType || ''}，請確認車輛資料及狀態。` : '目前沒有可派駕駛，請先到基礎資料建立駕駛人員。'}
                                </div>
                              )}
                              <div className="dispatch-form-grid">
                                <label className="form-field">
                                  <span className="field-label">指派車輛 <b>*</b></span>
                                  <select className="form-select" value={dispatchForm.vehicleId} onChange={(event) => setDispatchForm((current) => ({ ...current, vehicleId: event.target.value }))} required disabled={!requestVehicles.length}>
                                    <option value="">請選擇可用車輛</option>
                                    {requestVehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate_no} · {vehicle.seats} 人座</option>)}
                                  </select>
                                </label>
                                {isSelfDrive ? (
                                  <div className="form-field">
                                    <span className="field-label">駕駛</span>
                                    <div className="assignment-driver-note">自駕駕駛：{request.selfDriveDriverName || request.self_drive_driver_name || request.created_by_name || '申請人'}</div>
                                  </div>
                                ) : (
                                  <label className="form-field">
                                    <span className="field-label">指派駕駛 <b>*</b></span>
                                    <select className="form-select" value={dispatchForm.driverPersonId} onChange={(event) => setDispatchForm((current) => ({ ...current, driverPersonId: event.target.value }))} required disabled={!activeDrivers.length}>
                                      <option value="">請選擇駕駛</option>
                                      {activeDrivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name} · {driver.unit_name || '未提供單位'}</option>)}
                                    </select>
                                  </label>
                                )}
                                <label className="form-field">
                                  <span className="field-label">預定出車 <b>*</b></span>
                                  <input className="form-control" type="datetime-local" value={dispatchForm.scheduledStartTime} onChange={(event) => setDispatchForm((current) => ({ ...current, scheduledStartTime: event.target.value }))} required />
                                </label>
                                <label className="form-field">
                                  <span className="field-label">預計還車 <b>*</b></span>
                                  <input className="form-control" type="datetime-local" value={dispatchForm.scheduledEndTime} min={dispatchForm.scheduledStartTime || undefined} onChange={(event) => setDispatchForm((current) => ({ ...current, scheduledEndTime: event.target.value }))} required />
                                </label>
                                <label className="form-field dispatch-notes-field">
                                  <span className="field-label">調度備註</span>
                                  <input className="form-control" value={dispatchForm.notes} onChange={(event) => setDispatchForm((current) => ({ ...current, notes: event.target.value }))} placeholder="選填" maxLength="500" />
                                </label>
                              </div>
                              <div className="dispatch-form-footer">
                                <span>系統會檢查車輛與駕駛的時段衝突。</span>
                                <button className="primary-action" type="submit" disabled={savingDispatch || !requestVehicles.length || (!isSelfDrive && !activeDrivers.length)}>
                                  <Check size={15} />{savingDispatch ? '派車中…' : '確認派車'}
                                </button>
                              </div>
                            </form>
                          )}
                        </article>
                      );
                    })}
                  </div>
                ) : <EmptyState title={search ? '找不到待安排案件' : '目前沒有待安排案件'} message={search ? '請換一組搜尋文字。' : '新的預約送出後會出現在這裡。'} />}
              </section>}
              <section className="content-panel full-panel dispatch-assigned-panel">
                <div className="panel-heading dispatch-calendar-heading">
                  <div><p className="panel-kicker">DISPATCH ASSIGNMENTS</p><h2>已派車 <span className="heading-count">{dispatchView === 'calendar' ? calendarDispatches.length : filteredDispatches.length}</span></h2></div>
                  {canOperateFleet && <div className="calendar-view-toggle" role="group" aria-label="派車顯示方式">
                    <button className={dispatchView === 'list' ? 'selected' : ''} type="button" onClick={() => setDispatchView('list')}><List size={15} />清單</button>
                    <button className={dispatchView === 'calendar' ? 'selected' : ''} type="button" onClick={() => setDispatchView('calendar')}><CalendarDays size={15} />日曆</button>
                  </div>}
                </div>
                {dispatchView === 'calendar' && canOperateFleet ? (
                  <>
                    <div className="calendar-toolbar">
                      <div className="calendar-date-navigation">
                        <button className="calendar-nav-button" type="button" aria-label="上一個日期範圍" onClick={() => setCalendarDate((current) => addCalendarDays(current, calendarView === 'week' ? -7 : -1))}><ChevronLeft size={16} /></button>
                        <button className="calendar-today-button" type="button" onClick={() => setCalendarDate(new Date())}>今天</button>
                        <button className="calendar-nav-button" type="button" aria-label="下一個日期範圍" onClick={() => setCalendarDate((current) => addCalendarDays(current, calendarView === 'week' ? 7 : 1))}><ChevronRight size={16} /></button>
                        <strong>{calendarPeriodLabel}</strong>
                      </div>
                      <div className="calendar-control-groups">
                        <div className="calendar-segmented" role="group" aria-label="時間檢視">
                          <button className={calendarView === 'week' ? 'selected' : ''} type="button" onClick={() => setCalendarView('week')}>週</button>
                          <button className={calendarView === 'day' ? 'selected' : ''} type="button" onClick={() => setCalendarView('day')}>日</button>
                        </div>
                        <div className="calendar-segmented" role="group" aria-label="資源檢視">
                          <button className={calendarResourceMode === 'vehicle' ? 'selected' : ''} type="button" onClick={() => setCalendarResourceMode('vehicle')}><CarFront size={14} />車輛</button>
                          <button className={calendarResourceMode === 'driver' ? 'selected' : ''} type="button" onClick={() => setCalendarResourceMode('driver')}><UserRound size={14} />駕駛</button>
                        </div>
                      </div>
                    </div>
                    {loading ? <div className="loading-lines"><span /><span /></div> : (
                      <div className="calendar-grid-scroll">
                        <div className="schedule-calendar-grid" style={{ gridTemplateColumns: `minmax(150px, 190px) repeat(${calendarDates.length}, minmax(${calendarView === 'week' ? '155px' : '260px'}, 1fr))` }}>
                          <div className="schedule-calendar-corner">{calendarResourceMode === 'vehicle' ? '車輛' : '駕駛'}</div>
                          {calendarDates.map((date) => {
                            const isToday = calendarDateKey(date) === calendarDateKey(new Date());
                            return <div className={`schedule-calendar-day ${isToday ? 'is-today' : ''}`} key={calendarDateKey(date)}>
                              <strong>{calendarDateLabel(date, { weekday: 'short' })}</strong><span>{calendarDateLabel(date, { month: 'numeric', day: 'numeric' })}</span>
                            </div>;
                          })}
                          {calendarResources.map((resource) => <Fragment key={resource.id}>
                            <div className="schedule-resource-cell">
                              {calendarResourceMode === 'vehicle' ? <CarFront size={16} /> : <UserRound size={16} />}
                              <span><strong>{resource.name}</strong><small>{resource.detail || (resource.status === 'disabled' ? '已停用' : '')}</small></span>
                            </div>
                            {calendarDates.map((date) => {
                              const dayEvents = getResourceDayEvents(calendarDispatches, resource.id, calendarResourceMode, date);
                              const dayKey = calendarDateKey(date);
                              const leaveEvents = calendarResourceMode === 'driver' ? driverLeaves.filter((leave) => Number(leave.driver_person_id) === Number(resource.id) && leave.status === 'approved' && String(leave.start_date).slice(0, 10) <= dayKey && String(leave.end_date).slice(0, 10) >= dayKey) : [];
                              return <div className="schedule-calendar-cell" key={`${resource.id}-${calendarDateKey(date)}`}>
                                {leaveEvents.map((leave) => <div className="schedule-event status-muted" key={`leave-${leave.id}`}><strong>請假</strong><small>{leave.reason}</small></div>)}
                                {dayEvents.map((dispatch) => {
                                  const request = requestsById.get(Number(dispatch.requestId));
                                  const status = dispatch.tripStatus || dispatch.dispatchStatus;
                                  return <button className={`schedule-event status-${status}`} type="button" key={dispatch.id} onClick={() => setSelectedCalendarDispatch(dispatch)}>
                                    <span>{calendarTimeLabel(dispatch.scheduledStartTime)}–{calendarTimeLabel(dispatch.scheduledEndTime)}</span>
                                    <strong>{dispatch.request_no || `案件 #${dispatch.requestId}`}</strong>
                                    {request?.destination && <small>{request.departureLocation} → {request.destination}</small>}
                                    <StatusBadge status={status} />
                                  </button>;
                                })}
                              </div>;
                            })}
                          </Fragment>)}
                          {!calendarResources.length && <div className="calendar-empty-message">目前沒有可顯示的資源。</div>}
                        </div>
                      </div>
                    )}
                  </>
                ) : loading ? <div className="loading-lines"><span /><span /></div> : filteredDispatches.length ? (
                  <div className="table-responsive"><table className="data-table full-table">
                    <thead><tr><th>案件編號</th><th>車牌</th><th>駕駛</th><th>預定出車</th><th>預定還車</th><th>狀態</th><th>行程操作</th></tr></thead>
                    <tbody>{filteredDispatches.map((dispatch) => {
                      const isReassigning = reassigningDispatchId === dispatch.id;
                      return (
                        <Fragment key={dispatch.id}>
                          <tr key={dispatch.id}>
                            <td><strong className="primary-cell">{dispatch.request_no || `案件 #${dispatch.requestId}`}</strong></td>
                            <td>{dispatch.plate_no || '—'}</td><td>{dispatch.driver_name || '—'}</td>
                            <td>{formatDate(dispatch.scheduledStartTime)}</td><td>{formatDate(dispatch.scheduledEndTime)}</td>
                            <td><StatusBadge status={dispatch.tripStatus || dispatch.dispatchStatus} /></td>
                            <td>
                              <div className="dispatch-inline-actions">
                                {canExecuteTrips && (dispatch.tripStatus || dispatch.dispatchStatus) === 'assigned' && (
                                  <button className="trip-action-button" type="button" onClick={() => openMileageDialog(dispatch, 'in_progress')} disabled={tripUpdatingId === dispatch.id}>
                                    <Route size={14} />記錄出車
                                  </button>
                                )}
                                {canExecuteTrips && (dispatch.tripStatus || dispatch.dispatchStatus) === 'in_progress' && (
                                  <button className="trip-action-button return-action" type="button" onClick={() => openMileageDialog(dispatch, 'completed')} disabled={tripUpdatingId === dispatch.id}>
                                    <Check size={14} />記錄還車
                                  </button>
                                )}
                                {canOperateFleet && <>
                                  <button className="trip-action-button" type="button" onClick={() => openReassignForm(dispatch)} disabled={cancelingDispatchId === dispatch.id}>
                                    重排派車
                                  </button>
                                  <button className="trip-action-button return-action" type="button" onClick={() => cancelDispatch(dispatch)} disabled={cancelingDispatchId === dispatch.id || tripUpdatingId === dispatch.id}>
                                    {cancelingDispatchId === dispatch.id ? '取消中…' : '取消派車'}
                                  </button>
                                </>}
                              </div>
                            </td>
                          </tr>
                          {canOperateFleet && isReassigning && (
                            <tr key={`${dispatch.id}-reassign`}>
                              <td colSpan={7}>
                                <form className="dispatch-assignment-form" onSubmit={(event) => submitReassignment(event, dispatch)}>
                                  {reassignmentError && <div className="form-error" role="alert"><CircleAlert size={16} />{reassignmentError}</div>}
                                  {reassignmentSuccess && <div className="success-bar" role="status"><Check size={17} />{reassignmentSuccess}</div>}
                                  <div className="dispatch-form-grid">
                                    <label className="form-field">
                                      <span className="field-label">重排車輛 <b>*</b></span>
                                      <select className="form-select" value={reassignmentForm.vehicleId} onChange={(event) => setReassignmentForm((current) => ({ ...current, vehicleId: event.target.value }))} required>
                                        <option value="">請選擇可用車輛</option>
                                        {availableVehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate_no} · {vehicle.seats} 人座</option>)}
                                      </select>
                                    </label>
                                    <label className="form-field">
                                      <span className="field-label">重排駕駛 <b>*</b></span>
                                      <select className="form-select" value={reassignmentForm.driverPersonId} onChange={(event) => setReassignmentForm((current) => ({ ...current, driverPersonId: event.target.value }))} required>
                                        <option value="">請選擇駕駛</option>
                                        {activeDrivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name} · {driver.unit_name || '未提供單位'}</option>)}
                                      </select>
                                    </label>
                                    <label className="form-field">
                                      <span className="field-label">重排出車 <b>*</b></span>
                                      <input className="form-control" type="datetime-local" value={reassignmentForm.scheduledStartTime} onChange={(event) => setReassignmentForm((current) => ({ ...current, scheduledStartTime: event.target.value }))} required />
                                    </label>
                                    <label className="form-field">
                                      <span className="field-label">重排還車 <b>*</b></span>
                                      <input className="form-control" type="datetime-local" value={reassignmentForm.scheduledEndTime} min={reassignmentForm.scheduledStartTime || undefined} onChange={(event) => setReassignmentForm((current) => ({ ...current, scheduledEndTime: event.target.value }))} required />
                                    </label>
                                    <label className="form-field dispatch-notes-field">
                                      <span className="field-label">調度備註</span>
                                      <input className="form-control" value={reassignmentForm.notes} onChange={(event) => setReassignmentForm((current) => ({ ...current, notes: event.target.value }))} placeholder="選填" maxLength="500" />
                                    </label>
                                  </div>
                                  <div className="dispatch-form-footer">
                                    <span>重排後會更新車輛、駕駛與時段。</span>
                                    <div className="inline-form-actions">
                                      <button className="trip-action-button return-action" type="button" onClick={() => setReassigningDispatchId(null)}>取消</button>
                                      <button className="primary-action" type="submit">確認重排</button>
                                    </div>
                                  </div>
                                </form>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}</tbody>
                  </table></div>
                ) : <EmptyState title="尚無派車資料" message="完成派車後會列在這裡。" />}
              </section>
            </>
          )}
          {activePage === 'trips' && (
            <section className="content-panel full-panel trip-record-panel">
              <div className="panel-heading"><div><p className="panel-kicker">COMPLETED TRIPS</p><h2>行駛紀錄表 <span className="heading-count">{filteredCompletedTrips.length}</span></h2></div></div>
              {loading ? <div className="loading-lines"><span /><span /></div> : filteredCompletedTrips.length ? (
                <div className="table-responsive"><table className="data-table full-table trip-record-table">
                  <thead><tr><th>案件 / 單位</th><th>車輛 / 駕駛</th><th>行程</th><th>用途 / 人數</th><th>出車時間</th><th>還車時間</th><th>出車里程</th><th>還車里程</th><th>行駛距離</th></tr></thead>
                  <tbody>{filteredCompletedTrips.map((dispatch) => {
                    const request = requestsById.get(Number(dispatch.requestId));
                    return <tr key={dispatch.id}>
                      <td><strong className="primary-cell">{dispatch.request_no || `案件 #${dispatch.requestId}`}</strong><span className="secondary-cell">{request?.unit_name || '—'}</span></td>
                      <td><strong className="primary-cell">{dispatch.plate_no || '—'}</strong><span className="secondary-cell">{dispatch.driver_name || '—'}</span></td>
                      <td className="trip-route-cell">{request?.departureLocation || '—'} <ChevronRight size={13} /> {request?.destination || '—'}</td>
                      <td><strong className="primary-cell">{request?.purpose || '—'}</strong><span className="secondary-cell">{request?.passengerCount ?? '—'} 人</span></td>
                      <td>{formatDate(dispatch.startedAt || dispatch.scheduledStartTime)}</td>
                      <td>{formatDate(dispatch.completedAt || dispatch.scheduledEndTime)}</td>
                      <td>{dispatch.startMileage != null ? `${Number(dispatch.startMileage).toLocaleString('zh-TW')} km` : '—'}</td>
                      <td>{dispatch.endMileage != null ? `${Number(dispatch.endMileage).toLocaleString('zh-TW')} km` : '—'}</td>
                      <td>{dispatch.distance != null ? `${Number(dispatch.distance).toLocaleString('zh-TW')} km` : '—'}</td>
                    </tr>;
                  })}</tbody>
                </table></div>
              ) : <EmptyState title={search ? '找不到符合的行駛紀錄' : '尚無已完成行程'} message={search ? '請換一組搜尋文字。' : '完成還車後，系統會自動產生行駛紀錄。'} />}
            </section>
          )}
          <footer className="page-footer"><span>公務車預約派遣管理</span><span>核心流程 · 預約 / 派車 / 行程</span></footer>
        </div>
      </main>
      {selectedCalendarDispatch && (
        <div className="edit-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedCalendarDispatch(null); }}>
          <section className="edit-dialog schedule-event-dialog" role="dialog" aria-modal="true" aria-labelledby="schedule-event-title">
            {(() => {
              const dispatch = selectedCalendarDispatch;
              const request = requestsById.get(Number(dispatch.requestId));
              const status = dispatch.tripStatus || dispatch.dispatchStatus;
              const canChangeSchedule = canOperateFleet && status !== 'completed';
              return <>
                <div className="panel-heading">
                  <div><p className="panel-kicker">DISPATCH DETAILS</p><h2 id="schedule-event-title">{dispatch.request_no || `案件 #${dispatch.requestId}`}</h2></div>
                  <button className="icon-button" type="button" title="關閉" aria-label="關閉派車詳情" onClick={() => setSelectedCalendarDispatch(null)}><X size={16} /></button>
                </div>
                <div className="schedule-event-detail-grid">
                  <div><span>派車狀態</span><StatusBadge status={status} /></div>
                  <div><span>車輛</span><strong>{dispatch.plate_no || '未指定'}</strong></div>
                  <div><span>駕駛</span><strong>{dispatch.driver_name || '未指定'}</strong></div>
                  <div><span>預定時段</span><strong>{calendarDateLabel(new Date(dispatch.scheduledStartTime), { year: 'numeric' })} {calendarTimeLabel(dispatch.scheduledStartTime)} – {calendarDateLabel(new Date(dispatch.scheduledEndTime), { year: 'numeric' })} {calendarTimeLabel(dispatch.scheduledEndTime)}</strong></div>
                  <div><span>行程</span><strong>{request?.departureLocation || '未提供'} → {request?.destination || '未提供'}</strong></div>
                  <div><span>用途／單位</span><strong>{request?.purpose || '未提供'} · {request?.unit_name || '未提供'}</strong></div>
                  {request?.contactPhone && <div><span>聯絡電話</span><strong>{request.contactPhone}</strong></div>}
                  {request?.notes && <div><span>案件備註</span><strong>{request.notes}</strong></div>}
                </div>
                {canChangeSchedule && <div className="edit-dialog-footer">
                  <span>重排會套用既有資源及時段衝突檢查。</span>
                  <div className="inline-form-actions">
                    <button className="trip-action-button return-action" type="button" onClick={() => { setSelectedCalendarDispatch(null); cancelDispatch(dispatch); }} disabled={cancelingDispatchId === dispatch.id}>取消派車</button>
                    <button className="primary-action" type="button" onClick={() => { setSelectedCalendarDispatch(null); setDispatchView('list'); openReassignForm(dispatch); }}><Pencil size={14} />重排派車</button>
                  </div>
                </div>}
              </>;
            })()}
          </section>
        </div>
      )}
      {mileageDialog && (
        <div className="edit-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setMileageDialog(null); }}>
          <section className="edit-dialog mileage-dialog" role="dialog" aria-modal="true" aria-labelledby="mileage-dialog-title">
            {(() => {
              const dispatch = dispatches.find((item) => Number(item.id) === Number(mileageDialog.dispatchId));
              const isDeparture = mileageDialog.tripStatus === 'in_progress';
              return <>
                <div className="panel-heading">
                  <div><p className="panel-kicker">TRIP ODOMETER</p><h2 id="mileage-dialog-title">{isDeparture ? '登錄出車里程' : '登錄還車里程'}</h2></div>
                  <button className="icon-button" type="button" title="關閉" aria-label="關閉里程視窗" onClick={() => setMileageDialog(null)}><X size={16} /></button>
                </div>
                <p className="mileage-context">{dispatch?.request_no || `案件 #${dispatch?.requestId}`} · {dispatch?.plate_no || '車輛未設定'}</p>
                <form className="edit-form" onSubmit={submitMileageReading}>
                  <label className="form-field">
                    <span className="field-label">{isDeparture ? '出車儀表讀數' : '還車儀表讀數'}（公里） <b>*</b></span>
                    <input className="form-control" type="number" min={isDeparture ? 0 : dispatch?.startMileage ?? 0} step="1" inputMode="numeric" autoFocus value={mileageValue} onChange={(event) => { setMileageValue(event.target.value); setMileageDialogError(''); }} required />
                  </label>
                  {!isDeparture && dispatch?.startMileage != null && <p className="mileage-context">出車讀數：{Number(dispatch.startMileage).toLocaleString('zh-TW')} km</p>}
                  {mileageDialogError && <div className="form-error" role="alert"><CircleAlert size={16} />{mileageDialogError}</div>}
                  <div className="edit-dialog-footer"><span>還車讀數不得小於出車讀數或該車前次紀錄。</span><div className="inline-form-actions"><button className="trip-action-button return-action" type="button" onClick={() => setMileageDialog(null)}>取消</button><button className="primary-action" type="submit" disabled={tripUpdatingId === mileageDialog.dispatchId}><Check size={15} />{tripUpdatingId === mileageDialog.dispatchId ? '儲存中…' : '確認里程'}</button></div></div>
                </form>
              </>;
            })()}
          </section>
        </div>
      )}
      {editingRecord && (
        <div className="edit-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditingRecord(null); }}>
          <section className="edit-dialog" role="dialog" aria-modal="true" aria-labelledby="edit-dialog-title">
            <div className="panel-heading">
              <div><p className="panel-kicker">MASTER DATA</p><h2 id="edit-dialog-title">編輯{({ unit: '單位', person: '人員', vehicle: '車輛', account: '帳號', 'medical-institution': '醫療院所' })[editingRecord.type]}</h2></div>
              <button className="icon-button" type="button" title="關閉" aria-label="關閉編輯視窗" onClick={() => setEditingRecord(null)}><X size={16} /></button>
            </div>
            {entityMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{entityMessage.error}</div>}
            <form className="edit-form" onSubmit={saveEntityEdit}>
              <div className="edit-form-grid">
                {editingRecord.type === 'unit' && <label className="form-field"><span className="field-label">單位名稱 <b>*</b></span><input className="form-control" value={entityForm.name || ''} onChange={(event) => setEntityForm((current) => ({ ...current, name: event.target.value }))} maxLength="100" required /></label>}
                {editingRecord.type === 'person' && <label className="form-field"><span className="field-label">姓名 <b>*</b></span><input className="form-control" value={entityForm.name || ''} onChange={(event) => setEntityForm((current) => ({ ...current, name: event.target.value }))} maxLength="80" required /></label>}
                {editingRecord.type === 'medical-institution' && <label className="form-field"><span className="field-label">院所名稱 <b>*</b></span><input className="form-control" value={entityForm.name || ''} onChange={(event) => setEntityForm((current) => ({ ...current, name: event.target.value }))} maxLength="120" required /></label>}
                {editingRecord.type === 'vehicle' && <>
                  <label className="form-field"><span className="field-label">車牌號碼 <b>*</b></span><input className="form-control" value={entityForm.plateNo || ''} onChange={(event) => setEntityForm((current) => ({ ...current, plateNo: event.target.value }))} maxLength="20" required /></label>
                  <label className="form-field"><span className="field-label">車種 <b>*</b></span><select className="form-select" value={entityForm.vehicleType || ''} onChange={(event) => setEntityForm((current) => ({ ...current, vehicleType: event.target.value }))} required><option value="">請重新分類車種</option>{vehicleTypeOptions.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
                  <label className="form-field"><span className="field-label">座位數 <b>*</b></span><input className="form-control" type="number" min="1" max="100" value={entityForm.seats || ''} onChange={(event) => setEntityForm((current) => ({ ...current, seats: event.target.value }))} required /></label>
                </>}
                {editingRecord.type === 'account' && <>
                  <label className="form-field"><span className="field-label">?? <b>*</b></span><input className="form-control" value={entityForm.username || ''} onChange={(event) => setEntityForm((current) => ({ ...current, username: event.target.value }))} maxLength="60" required /></label>
                  <label className="form-field"><span className="field-label">???? <b>*</b></span><input className="form-control" type="email" value={entityForm.email || ''} onChange={(event) => setEntityForm((current) => ({ ...current, email: event.target.value }))} maxLength="120" required /></label>
                  <label className="form-field"><span className="field-label">新密碼（留空則不變更）</span><input className="form-control" type="password" autoComplete="new-password" value={entityForm.password || ''} onChange={(event) => setEntityForm((current) => ({ ...current, password: event.target.value }))} minLength="12" maxLength="128" /></label>
                  <fieldset className="form-field"><legend className="field-label">角色 <b>*</b></legend><div className="master-options">{roles.map((role) => <label className="check-option" key={role.id}><input type="checkbox" checked={(entityForm.roleIds || []).includes(String(role.id))} onChange={(event) => setEntityForm((current) => ({ ...current, roleIds: event.target.checked ? [...(current.roleIds || []), String(role.id)] : (current.roleIds || []).filter((id) => id !== String(role.id)) }))} /><span>{role.name}</span></label>)}</div></fieldset>
                  <label className="form-field"><span className="field-label">申請人姓名???????</span><select className="form-select" value={entityForm.personId || ''} onChange={(event) => setEntityForm((current) => ({ ...current, personId: event.target.value }))}><option value="">?????</option>{activePersons.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
                </>}
              </div>
              <div className="edit-dialog-footer"><span>修改會保留原始資料歷程。</span><div className="inline-form-actions"><button className="trip-action-button return-action" type="button" onClick={() => setEditingRecord(null)}>取消</button><button className="primary-action" type="submit" disabled={savingEntity}><Check size={15} />{savingEntity ? '儲存中…' : '儲存變更'}</button></div></div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
export default App;
