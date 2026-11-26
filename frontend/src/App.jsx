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
  { id: 'master-data', label: '基礎資料', icon: Building2 },
  { id: 'requests', label: '預約案件', icon: CalendarDays },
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

const emptyBookingForm = {
  unitId: '',
  createdByPersonId: '',
  bookingType: 'dispatch',
  purpose: '',
  startTime: '',
  endTime: '',
  departureLocation: '',
  destination: '',
  passengerCount: '1',
  contactPhone: '',
  notes: '',
};

const emptyUnitForm = { code: '', name: '', unitType: 'department', parentUnitId: '' };
const emptyPersonForm = { name: '', unitId: '', phone: '', email: '', isDriver: false, selfDrivingEligible: false };
const emptyVehicleForm = { plateNo: '', vehicleNo: '', vehicleType: 'car', seats: '5', ownerUnitId: '', status: 'available' };
const emptyDispatchForm = { vehicleId: '', driverPersonId: '', scheduledStartTime: '', scheduledEndTime: '', notes: '' };

function PublicBookingForm() {
  const [options, setOptions] = useState({ units: [], persons: [] });
  const [values, setValues] = useState({ unitId: '', createdByPersonId: '', purpose: '', contactPhone: '', notes: '' });
  const [legs, setLegs] = useState([
    { legType: 'outbound', startTime: '', endTime: '', departureLocation: '', destination: '', passengerCount: '1' },
    { legType: 'return', startTime: '', endTime: '', departureLocation: '', destination: '', passengerCount: '1' },
  ]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { fetch('/api/public/booking-options').then(async (response) => { if (!response.ok) throw new Error('無法載入單位及申請人清單'); setOptions(await response.json()); }).catch((failure) => setError(failure.message)); }, []);
  const updateLeg = (index, key, value) => setLegs((current) => current.map((leg, i) => i === index ? { ...leg, [key]: value } : leg));
  async function submit(event) {
    event.preventDefault(); setSaving(true); setError(''); setMessage('');
    try {
      const response = await fetch('/api/public/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...values, unitId: Number(values.unitId), createdByPersonId: Number(values.createdByPersonId), legs: legs.map((leg) => ({ ...leg, passengerCount: Number(leg.passengerCount), startTime: leg.startTime.replace('T', ' '), endTime: leg.endTime.replace('T', ' ') })) }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.message || '送出失敗');
      setMessage(`預約已送出，案件編號：${result.requestNo}`);
    } catch (failure) { setError(failure.message); } finally { setSaving(false); }
  }
  return <main className="auth-shell"><section className="content-panel booking-panel" style={{ width: 'min(900px, 96vw)', margin: '32px auto', padding: 28 }}><p className="panel-kicker">TRAVEL REQUEST</p><h1>公務車預約填寫</h1><p>填妥去程與回程需求後送出，案件會進入後台待調度清單。</p>{message && <div className="success-bar" role="status">{message}</div>}{error && <div className="form-error" role="alert">{error}</div>}<form className="booking-form" onSubmit={submit}><div className="form-grid"><label className="form-field"><span className="field-label">申請單位</span><select className="form-select" value={values.unitId} onChange={(event) => setValues((v) => ({ ...v, unitId: event.target.value, createdByPersonId: '' }))} required><option value="">請選擇</option>{options.units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}</select></label><label className="form-field"><span className="field-label">申請人</span><select className="form-select" value={values.createdByPersonId} onChange={(event) => setValues((v) => ({ ...v, createdByPersonId: event.target.value }))} required><option value="">請選擇</option>{options.persons.filter((person) => String(person.unitId) === values.unitId).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label><label className="form-field"><span className="field-label">用途</span><input className="form-control" value={values.purpose} onChange={(e) => setValues((v) => ({ ...v, purpose: e.target.value }))} required /></label><label className="form-field"><span className="field-label">聯絡電話</span><input className="form-control" type="tel" value={values.contactPhone} onChange={(e) => setValues((v) => ({ ...v, contactPhone: e.target.value }))} required /></label></div>{legs.map((leg, index) => <section className="content-panel" key={leg.legType} style={{ marginTop: 20, padding: 18 }}><h2>{index === 0 ? '去程' : '回程'}</h2><div className="form-grid">{[['startTime','出發時間','datetime-local'],['endTime','預計結束','datetime-local'],['departureLocation','出發地','text'],['destination','目的地','text'],['passengerCount','乘車人數','number']].map(([key,label,type]) => <label className="form-field" key={key}><span className="field-label">{label}</span><input className="form-control" type={type} min={type==='number' ? 1 : undefined} value={leg[key]} onChange={(e) => updateLeg(index,key,e.target.value)} required /></label>)}</div></section>)}<label className="form-field" style={{ marginTop: 16 }}><span className="field-label">備註</span><textarea className="form-control" value={values.notes} onChange={(e) => setValues((v) => ({ ...v, notes: e.target.value }))} /></label><button className="primary-action" type="submit" disabled={saving}>{saving ? '送出中…' : '送出預約'}</button></form></section></main>;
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
  const [persons, setPersons] = useState([]);
  const [roles, setRoles] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [apiOnline, setApiOnline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [showBookingForm, setShowBookingForm] = useState(false);
  const [bookingForm, setBookingForm] = useState(emptyBookingForm);
  const [bookingError, setBookingError] = useState('');
  const [bookingSuccess, setBookingSuccess] = useState('');
  const [savingBooking, setSavingBooking] = useState(false);
  const [editingRequestId, setEditingRequestId] = useState(null);
  const [unitForm, setUnitForm] = useState(emptyUnitForm);
  const [personForm, setPersonForm] = useState(emptyPersonForm);
  const [unitMessage, setUnitMessage] = useState({ error: '', success: '' });
  const [personMessage, setPersonMessage] = useState({ error: '', success: '' });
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
  const [accountForm, setAccountForm] = useState({ username: '', email: '', password: '', roleId: '', personId: '', status: 'active' });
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
      const isAdmin = currentUser.roleCode === 'admin';
      const canOperateFleet = ['admin', 'dispatcher'].includes(currentUser.roleCode);
      setAuthUser(currentUser);
      if (['applicant', 'unit_clerk'].includes(currentUser.roleCode)) {
        setBookingForm((current) => ({
          ...current,
          unitId: String(currentUser.unitId || ''),
          createdByPersonId: current.createdByPersonId || String(currentUser.personId || ''),
        }));
      }

      const endpoints = {
        health: fetch('/api/health'),
        requests: fetch('/api/requests'),
        dispatches: fetch('/api/dispatches'),
        units: fetch('/api/units'),
        persons: fetch('/api/persons'),
        vehicles: fetch('/api/vehicles'),
      };
      if (canOperateFleet) {
        endpoints.dashboard = fetch('/api/reports/dashboard');
        endpoints.auditLogs = fetch('/api/audit-logs');
      }
      if (['admin', 'dispatcher', 'driver'].includes(currentUser.roleCode)) {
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

  function updateBookingField(event) {
    const { name, value } = event.target;
    setBookingForm((current) => ({
      ...current,
      [name]: value,
      ...(name === 'unitId' ? { createdByPersonId: '' } : {}),
    }));
    setBookingError('');
    setBookingSuccess('');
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

  async function submitBooking(event) {
    event.preventDefault();
    setBookingError('');
    setBookingSuccess('');

    if (bookingForm.bookingType === 'self_drive') {
      const driver = persons.find((person) => String(person.id) === bookingForm.createdByPersonId);
      if (!driver?.self_driving_eligible) {
        setBookingError('自駕申請人須具備自駕資格，請選擇符合資格的人員。');
        return;
      }
    }

    if (new Date(bookingForm.endTime) <= new Date(bookingForm.startTime)) {
      setBookingError('預計還車時間必須晚於出車時間。');
      return;
    }

    setSavingBooking(true);
    try {
      const payload = {
        createdByPersonId: Number(bookingForm.createdByPersonId),
        actualDriverPersonId: bookingForm.bookingType === 'self_drive'
          ? Number(bookingForm.createdByPersonId)
          : undefined,
        unitId: Number(bookingForm.unitId),
        bookingType: bookingForm.bookingType,
        purpose: bookingForm.purpose.trim(),
        startTime: `${bookingForm.startTime.replace('T', ' ')}:00`,
        endTime: `${bookingForm.endTime.replace('T', ' ')}:00`,
        departureLocation: bookingForm.departureLocation.trim(),
        destination: bookingForm.destination.trim(),
        passengerCount: Number(bookingForm.passengerCount),
        contactPhone: bookingForm.contactPhone.trim(),
        notes: bookingForm.notes.trim(),
      };
      const response = await fetch(editingRequestId ? `/api/requests/${editingRequestId}` : '/api/requests', {
        method: editingRequestId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `送出失敗（${response.status}）`);

      setBookingSuccess(editingRequestId ? `案件已補正並重新送出：${result.requestNo}` : `預約已送出，案件編號：${result.requestNo}`);
      setBookingForm(emptyBookingForm);
      setEditingRequestId(null);
      setShowBookingForm(false);
      await loadData({ quiet: true });
    } catch (submitError) {
      setBookingError(submitError.message || '預約送出失敗，請稍後再試。');
    } finally {
      setSavingBooking(false);
    }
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

  function editCorrection(request) {
    setEditingRequestId(request.id);
    setBookingForm({
      unitId: String(request.unitId || request.unit_id || ''), createdByPersonId: String(request.createdByPersonId || request.created_by_person_id || ''),
      bookingType: request.bookingType || request.booking_type, purpose: request.purpose || '', startTime: toDateTimeInput(request.startTime || request.start_time), endTime: toDateTimeInput(request.endTime || request.end_time),
      departureLocation: request.departureLocation || request.departure_location || '', destination: request.destination || '', passengerCount: String(request.passengerCount || request.passenger_count || 1), contactPhone: request.contactPhone || request.contact_phone || '', notes: request.notes || '',
    });
    setShowBookingForm(true);
    setActivePage('requests');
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
          code: unitForm.code.trim(),
          name: unitForm.name.trim(),
          unitType: unitForm.unitType,
          parentUnitId: unitForm.parentUnitId ? Number(unitForm.parentUnitId) : null,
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
          unitId: Number(personForm.unitId),
          phone: personForm.phone.trim(),
          email: personForm.email.trim(),
          isDriver: personForm.isDriver,
          selfDrivingEligible: personForm.selfDrivingEligible,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `新增人員失敗（${response.status}）`);

      setPersonForm({ ...emptyPersonForm, unitId: personForm.unitId });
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
          vehicleNo: vehicleForm.vehicleNo.trim(),
          vehicleType: vehicleForm.vehicleType,
          seats: Number(vehicleForm.seats),
          ownerUnitId: Number(vehicleForm.ownerUnitId),
          status: vehicleForm.status,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = response.status === 409 ? '此車牌已登錄，請確認車牌號碼。' : result.message;
        throw new Error(message || `新增車輛失敗（${response.status}）`);
      }

      setVehicleForm({ ...emptyVehicleForm, ownerUnitId: vehicleForm.ownerUnitId });
      setVehicleMessage({ error: '', success: `已新增車輛：${result.plate_no}` });
      await loadData({ quiet: true });
    } catch (submitError) {
      setVehicleMessage({ error: submitError.message || '新增車輛失敗，請稍後再試。', success: '' });
    } finally {
      setSavingVehicle(false);
    }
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
        ? request.createdByPersonId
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
          roleId: Number(accountForm.roleId),
          personId: Number(accountForm.personId),
          status: accountForm.status,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `新增帳號失敗（${response.status}）`);

      setAccountForm({ username: '', email: '', password: '', roleId: '', personId: '', status: 'active' });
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
      setEntityForm({ code: record.code || '', name: record.name || '', unitType: record.unit_type || 'department', parentUnitId: record.parent_unit_id ? String(record.parent_unit_id) : '' });
    } else if (type === 'person') {
      setEntityForm({ name: record.name || '', unitId: String(record.unit_id || ''), phone: record.phone || '', email: record.email || '', isDriver: Boolean(record.is_driver), selfDrivingEligible: Boolean(record.self_driving_eligible) });
    } else if (type === 'vehicle') {
      setEntityForm({ plateNo: record.plate_no || '', vehicleNo: record.vehicle_no || '', vehicleType: record.vehicle_type || 'car', seats: String(record.seats || ''), ownerUnitId: String(record.owner_unit_id || '') });
    } else {
      setEntityForm({ username: record.username || '', email: record.email || '', roleId: String(record.role_id || ''), personId: record.person_id ? String(record.person_id) : '' });
    }
  }

  async function saveEntityEdit(event) {
    event.preventDefault();
    if (!editingRecord) return;
    setSavingEntity(true);
    setEntityMessage({ error: '', success: '' });
    const { type, id } = editingRecord;
    const payload = { ...entityForm };
    if (type === 'unit') payload.parentUnitId = entityForm.parentUnitId ? Number(entityForm.parentUnitId) : null;
    if (type === 'person') payload.unitId = Number(entityForm.unitId);
    if (type === 'vehicle') {
      payload.seats = Number(entityForm.seats);
      payload.ownerUnitId = Number(entityForm.ownerUnitId);
    }
    if (type === 'account') {
      payload.roleId = Number(entityForm.roleId);
      payload.personId = entityForm.personId ? Number(entityForm.personId) : null;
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
    const labels = { unit: '單位', person: '人員', vehicle: '車輛', account: '帳號' };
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

  const roleCode = authUser?.roleCode;
  const isAdmin = roleCode === 'admin';
  const canOperateFleet = ['admin', 'dispatcher'].includes(roleCode);
  const canCreateRequest = ['admin', 'dispatcher', 'unit_clerk', 'applicant'].includes(roleCode);
  const canExecuteTrips = ['admin', 'dispatcher', 'driver'].includes(roleCode);
  const rolePages = {
    admin: navigation.map((item) => item.id),
    dispatcher: ['overview', 'requests', 'dispatches', 'dispatch-history', 'trips', 'reports', 'driver-records'],
    unit_clerk: ['overview', 'requests', 'dispatches'],
    applicant: ['overview', 'requests', 'dispatches'],
    driver: ['overview', 'dispatches', 'trips', 'driver-records'],
  };
  const visibleNavigation = navigation.filter((item) => rolePages[roleCode]?.includes(item.id));
  const pageTitle = navigation.find((item) => item.id === activePage)?.label || '營運總覽';
  const activeUnits = units.filter((unit) => unit.status === 'active');
  const bookingUnits = roleCode === 'unit_clerk' || roleCode === 'applicant'
    ? units.filter((unit) => Number(unit.id) === Number(authUser.unitId))
    : activeUnits;
  const activePersons = persons.filter((person) => person.status === 'active');
  const availableVehicles = vehicles.filter((vehicle) => vehicle.status === 'available');
  const activeDrivers = activePersons.filter((person) => person.is_driver);
  const filteredUnits = units.filter((unit) => `${unit.code} ${unit.name} ${unit.parent_name || ''}`.toLowerCase().includes(search.toLowerCase()));
  const filteredPersons = persons.filter((person) => `${person.name} ${person.unit_name || ''} ${person.phone || ''} ${person.email || ''}`.toLowerCase().includes(search.toLowerCase()));
  const filteredVehicles = vehicles.filter((vehicle) => `${vehicle.plate_no} ${vehicle.vehicle_no || ''} ${vehicle.vehicle_type} ${vehicle.owner_unit_name || ''}`.toLowerCase().includes(search.toLowerCase()));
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
  const filteredAccounts = accounts.filter((account) => `${account.username} ${account.email || ''} ${account.role_name || ''} ${account.person_name || ''}`.toLowerCase().includes(search.toLowerCase()));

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
                    ? '維護預約與車輛派遣所需的單位、人員及車籍資料。'
                    : '檢視並追蹤公務車預約派遣流程。'}
              </p>
            </div>
            {activePage !== 'overview' && (
              <div className="heading-actions">
                {activePage === 'requests' && canCreateRequest && (
                  <button className="primary-action" type="button" onClick={() => { setShowBookingForm((shown) => !shown); setBookingError(''); setBookingSuccess(''); }}>
                    {showBookingForm ? <X size={16} /> : <Plus size={16} />}
                    {showBookingForm ? '關閉表單' : '新增預約'}
                  </button>
                )}
                {activePage === 'trips' && (
                  <button className="icon-button print-action" type="button" title="列印行駛紀錄表" aria-label="列印行駛紀錄表" onClick={() => window.print()}>
                    <Printer size={17} />
                  </button>
                )}
                <label className="search-box">
                  <Search size={17} />
                  <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={activePage === 'master-data' ? '搜尋單位、人員或車輛' : activePage === 'dispatch-history' ? '搜尋派車編號、異動或操作人員' : '搜尋案件、單位或車輛'} />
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
                <Metric label="全部預約" value={loading ? '—' : dashboard?.requestSummary?.total ?? requests.length} note="累計案件" icon={CalendarDays} tone="tone-coral" />
                <Metric label="待處理需求" value={loading ? '—' : waitingRequests.length} note="等待調度安排" icon={Clock3} tone="tone-yellow" trend={waitingRequests.length ? '需要留意' : ''} />
                <Metric label="執行中派車" value={loading ? '—' : activeTrips.length} note="已派車或行程中" icon={Truck} tone="tone-green" />
                <Metric label="可用車輛" value={loading ? '—' : dashboard?.availableVehicles ?? 0} note={`車輛總數 ${dashboard?.totalVehicles ?? 0} 輛`} icon={CarFront} tone="tone-blue" />
              </section>

              <section className="overview-grid">
                <div className="content-panel request-panel">
                  <div className="panel-heading">
                    <div><p className="panel-kicker">REQUEST QUEUE</p><h2>待處理預約</h2></div>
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

          {activePage === 'master-data' && isAdmin && (
            <>
            {entityMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{entityMessage.error}</div>}
            {entityMessage.success && <div className="success-bar" role="status"><Check size={16} />{entityMessage.success}</div>}
            <div className="master-data-grid">
              <section className="content-panel master-panel">
                <div className="panel-heading">
                  <div><p className="panel-kicker">ORGANIZATIONS</p><h2>單位資料 <span className="heading-count">{filteredUnits.length}</span></h2></div>
                  <span className="panel-icon"><Building2 size={18} /></span>
                </div>
                <form className="master-form" onSubmit={submitUnit}>
                  <label className="form-field">
                    <span className="field-label">單位代碼 <b>*</b></span>
                    <input className="form-control" name="code" value={unitForm.code} onChange={(event) => { setUnitForm((current) => ({ ...current, code: event.target.value })); setUnitMessage({ error: '', success: '' }); }} placeholder="例如：GEN-001" maxLength="30" required />
                  </label>
                  <label className="form-field">
                    <span className="field-label">單位名稱 <b>*</b></span>
                    <input className="form-control" name="name" value={unitForm.name} onChange={(event) => { setUnitForm((current) => ({ ...current, name: event.target.value })); setUnitMessage({ error: '', success: '' }); }} placeholder="例如：總務處" maxLength="100" required />
                  </label>
                  <label className="form-field">
                    <span className="field-label">單位類型 <b>*</b></span>
                    <select className="form-select" value={unitForm.unitType} onChange={(event) => setUnitForm((current) => ({ ...current, unitType: event.target.value }))}>
                      <option value="department">機關 / 處室</option>
                      <option value="division">科 / 組</option>
                      <option value="office">其他單位</option>
                    </select>
                  </label>
                  <label className="form-field">
                    <span className="field-label">上層單位</span>
                    <select className="form-select" value={unitForm.parentUnitId} onChange={(event) => setUnitForm((current) => ({ ...current, parentUnitId: event.target.value }))}>
                      <option value="">無（最上層）</option>
                      {activeUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                    </select>
                  </label>
                  {unitMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{unitMessage.error}</div>}
                  {unitMessage.success && <div className="success-bar" role="status"><Check size={16} />{unitMessage.success}</div>}
                  <button className="primary-action" type="submit" disabled={savingUnit}><Plus size={15} />{savingUnit ? '新增中…' : '新增單位'}</button>
                </form>
                <div className="master-table-wrap">
                  {filteredUnits.length ? (
                    <div className="table-responsive"><table className="data-table full-table">
                      <thead><tr><th>代碼 / 名稱</th><th>類型</th><th>上層單位</th><th>狀態</th><th>操作</th></tr></thead>
                      <tbody>{filteredUnits.map((unit) => <tr key={unit.id}>
                        <td><strong className="primary-cell">{unit.code}</strong><span className="secondary-cell">{unit.name}</span></td>
                        <td>{unit.unit_type === 'division' ? '科 / 組' : unit.unit_type === 'office' ? '其他單位' : '機關 / 處室'}</td>
                        <td>{unit.parent_name || '—'}</td>
                        <td><StatusBadge status={unit.status === 'active' ? 'available' : 'disabled'} /></td>
                        <td className="master-actions">
                          <button className="icon-button" type="button" title="編輯單位" aria-label={`編輯單位 ${unit.name}`} onClick={() => openEntityEditor('unit', unit)}><Pencil size={14} /></button>
                          <button className="icon-button" type="button" title={unit.status === 'disabled' ? '啟用單位' : '停用單位'} aria-label={`${unit.status === 'disabled' ? '啟用' : '停用'}單位 ${unit.name}`} onClick={() => toggleEntityStatus('unit', unit)}><Power size={14} /></button>
                        </td>
                      </tr>)}</tbody>
                    </table></div>
                  ) : <EmptyState title={search ? '找不到符合的單位' : '尚未建立單位'} message={search ? '請換一組搜尋文字。' : '新增單位後，就能登錄所屬人員。'} />}
                </div>
              </section>

              <section className="content-panel master-panel">
                <div className="panel-heading">
                  <div><p className="panel-kicker">PEOPLE</p><h2>人員資料 <span className="heading-count">{filteredPersons.length}</span></h2></div>
                  <span className="panel-icon"><UserRound size={18} /></span>
                </div>
                {!activeUnits.length && <div className="form-notice">請先新增有效單位，再登錄人員。</div>}
                <form className="master-form" onSubmit={submitPerson}>
                  <label className="form-field">
                    <span className="field-label">姓名 <b>*</b></span>
                    <input className="form-control" name="name" value={personForm.name} onChange={(event) => { setPersonForm((current) => ({ ...current, name: event.target.value })); setPersonMessage({ error: '', success: '' }); }} placeholder="請輸入姓名" maxLength="80" required />
                  </label>
                  <label className="form-field">
                    <span className="field-label">所屬單位 <b>*</b></span>
                    <select className="form-select" value={personForm.unitId} onChange={(event) => { setPersonForm((current) => ({ ...current, unitId: event.target.value })); setPersonMessage({ error: '', success: '' }); }} required disabled={!activeUnits.length}>
                      <option value="">請選擇單位</option>
                      {activeUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                    </select>
                  </label>
                  <label className="form-field">
                    <span className="field-label">聯絡電話</span>
                    <input className="form-control" type="tel" name="phone" value={personForm.phone} onChange={(event) => setPersonForm((current) => ({ ...current, phone: event.target.value }))} maxLength="30" />
                  </label>
                  <label className="form-field">
                    <span className="field-label">電子郵件</span>
                    <input className="form-control" type="email" name="email" value={personForm.email} onChange={(event) => setPersonForm((current) => ({ ...current, email: event.target.value }))} maxLength="160" />
                  </label>
                  <div className="master-options">
                    <label className="check-option"><input type="checkbox" checked={personForm.isDriver} onChange={(event) => setPersonForm((current) => ({ ...current, isDriver: event.target.checked }))} /><span>可擔任公務駕駛</span></label>
                    <label className="check-option"><input type="checkbox" checked={personForm.selfDrivingEligible} onChange={(event) => setPersonForm((current) => ({ ...current, selfDrivingEligible: event.target.checked }))} /><span>具自駕資格</span></label>
                  </div>
                  {personMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{personMessage.error}</div>}
                  {personMessage.success && <div className="success-bar" role="status"><Check size={16} />{personMessage.success}</div>}
                  <button className="primary-action" type="submit" disabled={savingPerson || !activeUnits.length}><Plus size={15} />{savingPerson ? '新增中…' : '新增人員'}</button>
                </form>
                <div className="master-table-wrap">
                  {filteredPersons.length ? (
                    <div className="table-responsive"><table className="data-table full-table">
                      <thead><tr><th>姓名</th><th>所屬單位</th><th>資格</th><th>狀態</th><th>操作</th></tr></thead>
                      <tbody>{filteredPersons.map((person) => <tr key={person.id}>
                        <td><strong className="primary-cell">{person.name}</strong><span className="secondary-cell">{person.phone || person.email || '未提供聯絡方式'}</span></td>
                        <td>{person.unit_name || '—'}</td>
                        <td>{person.self_driving_eligible ? '可自駕' : person.is_driver ? '駕駛' : '一般人員'}</td>
                        <td><StatusBadge status={person.status === 'active' ? 'available' : 'disabled'} /></td>
                        <td className="master-actions">
                          <button className="icon-button" type="button" title="編輯人員" aria-label={`編輯人員 ${person.name}`} onClick={() => openEntityEditor('person', person)}><Pencil size={14} /></button>
                          <button className="icon-button" type="button" title={person.status === 'disabled' ? '啟用人員' : '停用人員'} aria-label={`${person.status === 'disabled' ? '啟用' : '停用'}人員 ${person.name}`} onClick={() => toggleEntityStatus('person', person)}><Power size={14} /></button>
                        </td>
                      </tr>)}</tbody>
                    </table></div>
                  ) : <EmptyState title={search ? '找不到符合的人員' : '尚未建立人員'} message={search ? '請換一組搜尋文字。' : '新增人員後即可提交預約申請。'} />}
                </div>
              </section>

              <section className="content-panel master-panel vehicle-panel">
                <div className="panel-heading">
                  <div><p className="panel-kicker">FLEET VEHICLES</p><h2>車輛資料 <span className="heading-count">{filteredVehicles.length}</span></h2></div>
                  <span className="panel-icon"><CarFront size={18} /></span>
                </div>
                {!activeUnits.length && <div className="form-notice">請先新增有效單位，再登錄所屬車輛。</div>}
                <form className="master-form vehicle-form" onSubmit={submitVehicle}>
                  <label className="form-field">
                    <span className="field-label">車牌號碼 <b>*</b></span>
                    <input className="form-control" name="plateNo" value={vehicleForm.plateNo} onChange={(event) => { setVehicleForm((current) => ({ ...current, plateNo: event.target.value })); setVehicleMessage({ error: '', success: '' }); }} placeholder="例如：ABC-1234" maxLength="20" required />
                  </label>
                  <label className="form-field">
                    <span className="field-label">車輛編號</span>
                    <input className="form-control" name="vehicleNo" value={vehicleForm.vehicleNo} onChange={(event) => setVehicleForm((current) => ({ ...current, vehicleNo: event.target.value }))} placeholder="選填" maxLength="30" />
                  </label>
                  <label className="form-field">
                    <span className="field-label">車種 <b>*</b></span>
                    <select className="form-select" value={vehicleForm.vehicleType} onChange={(event) => setVehicleForm((current) => ({ ...current, vehicleType: event.target.value }))}>
                      <option value="car">轎車</option>
                      <option value="van">廂型車</option>
                      <option value="minibus">小型巴士</option>
                      <option value="bus">大型巴士</option>
                      <option value="other">其他</option>
                    </select>
                  </label>
                  <label className="form-field">
                    <span className="field-label">座位數 <b>*</b></span>
                    <input className="form-control" type="number" name="seats" value={vehicleForm.seats} onChange={(event) => setVehicleForm((current) => ({ ...current, seats: event.target.value }))} min="1" max="100" required />
                  </label>
                  <label className="form-field">
                    <span className="field-label">保管單位 <b>*</b></span>
                    <select className="form-select" value={vehicleForm.ownerUnitId} onChange={(event) => { setVehicleForm((current) => ({ ...current, ownerUnitId: event.target.value })); setVehicleMessage({ error: '', success: '' }); }} required disabled={!activeUnits.length}>
                      <option value="">請選擇單位</option>
                      {activeUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                    </select>
                  </label>
                  {vehicleMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{vehicleMessage.error}</div>}
                  {vehicleMessage.success && <div className="success-bar" role="status"><Check size={16} />{vehicleMessage.success}</div>}
                  <button className="primary-action" type="submit" disabled={savingVehicle || !activeUnits.length}><Plus size={15} />{savingVehicle ? '新增中…' : '新增車輛'}</button>
                </form>
                <div className="master-table-wrap">
                  {filteredVehicles.length ? (
                    <div className="table-responsive"><table className="data-table full-table">
                      <thead><tr><th>車牌 / 編號</th><th>車種</th><th>座位</th><th>保管單位</th><th>狀態</th><th>操作</th></tr></thead>
                      <tbody>{filteredVehicles.map((vehicle) => <tr key={vehicle.id}>
                        <td><strong className="primary-cell">{vehicle.plate_no}</strong><span className="secondary-cell">{vehicle.vehicle_no || '未設定編號'}</span></td>
                        <td>{{ car: '轎車', van: '廂型車', minibus: '小型巴士', bus: '大型巴士', other: '其他' }[vehicle.vehicle_type] || vehicle.vehicle_type}</td>
                        <td>{vehicle.seats} 人</td>
                        <td>{vehicle.owner_unit_name || '—'}</td>
                        <td><StatusBadge status={vehicle.status} /></td>
                        <td className="master-actions">
                          <button className="icon-button" type="button" title="編輯車輛" aria-label={`編輯車輛 ${vehicle.plate_no}`} onClick={() => openEntityEditor('vehicle', vehicle)}><Pencil size={14} /></button>
                          <button className="icon-button" type="button" title={vehicle.status === 'disabled' ? '啟用車輛' : '停用車輛'} aria-label={`${vehicle.status === 'disabled' ? '啟用' : '停用'}車輛 ${vehicle.plate_no}`} onClick={() => toggleEntityStatus('vehicle', vehicle)}><Power size={14} /></button>
                        </td>
                      </tr>)}</tbody>
                    </table></div>
                  ) : <EmptyState title={search ? '找不到符合的車輛' : '尚未建立車輛'} message={search ? '請換一組搜尋文字。' : '新增車輛後即可供後續調度使用。'} />}
                </div>
              </section>

              <section className="content-panel master-panel account-panel">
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
                  <label className="form-field">
                    <span className="field-label">角色 <b>*</b></span>
                    <select className="form-select" value={accountForm.roleId} onChange={(event) => setAccountForm((current) => ({ ...current, roleId: event.target.value }))} required disabled={!roles.length}>
                      <option value="">請選擇角色</option>
                      {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
                    </select>
                  </label>
                  <label className="form-field">
                    <span className="field-label">關聯人員 <b>*</b></span>
                    <select className="form-select" value={accountForm.personId} onChange={(event) => setAccountForm((current) => ({ ...current, personId: event.target.value }))} required disabled={!persons.length}>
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
                  <button className="primary-action" type="submit" disabled={savingAccount || !roles.length || !persons.length}><Plus size={15} />{savingAccount ? '新增中…' : '新增帳號'}</button>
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
                              <button className="icon-button" type="button" title="編輯帳號" aria-label={`編輯帳號 ${account.username}`} onClick={() => openEntityEditor('account', account)}><Pencil size={14} /></button>
                              <button className="icon-button" type="button" title={account.status === 'disabled' ? '啟用帳號' : '停用帳號'} aria-label={`${account.status === 'disabled' ? '啟用' : '停用'}帳號 ${account.username}`} onClick={() => toggleEntityStatus('account', account)}><Power size={14} /></button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : <EmptyState title={search ? '找不到帳號' : '尚未建立帳號'} message={search ? '請換一組搜尋文字。' : '新增人員和角色後，即可建立帳號。'} />}
                  </div>
                </div>
              </section>
            </div>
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
              {bookingSuccess && <div className="success-bar" role="status"><Check size={17} />{bookingSuccess}</div>}
              {showBookingForm && (
                <section className="content-panel booking-panel">
                  <div className="panel-heading"><div><p className="panel-kicker">NEW REQUEST</p><h2>填寫用車需求</h2></div></div>
                  {bookingError && <div className="form-error" role="alert"><CircleAlert size={16} />{bookingError}</div>}
                  {(!units.length || !persons.length) && !loading && (
                    <div className="form-notice">目前沒有可選的單位或人員資料，請先由管理者建立基本資料。</div>
                  )}
                  <form className="booking-form" onSubmit={submitBooking}>
                    <div className="booking-type-row">
                      <span className="field-label">用車方式</span>
                      <div className="booking-type-control" role="group" aria-label="用車方式">
                        <button className={bookingForm.bookingType === 'dispatch' ? 'selected' : ''} type="button" onClick={() => setBookingForm((current) => ({ ...current, bookingType: 'dispatch' }))}>機關派駕</button>
                        <button className={bookingForm.bookingType === 'self_drive' ? 'selected' : ''} type="button" onClick={() => setBookingForm((current) => ({ ...current, bookingType: 'self_drive' }))}>自駕</button>
                      </div>
                    </div>
                    <div className="form-grid">
                      <label className="form-field">
                        <span className="field-label">申請單位 <b>*</b></span>
                        <select className="form-select" name="unitId" value={bookingForm.unitId} onChange={updateBookingField} required disabled={['applicant', 'unit_clerk'].includes(roleCode)}>
                          <option value="">請選擇單位</option>
                          {bookingUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                        </select>
                      </label>
                      <label className="form-field">
                        <span className="field-label">申請人 <b>*</b></span>
                        <select className="form-select" name="createdByPersonId" value={bookingForm.createdByPersonId} onChange={updateBookingField} required disabled={!bookingForm.unitId}>
                          <option value="">{bookingForm.unitId ? '請選擇申請人' : '請先選擇單位'}</option>
                          {persons.filter((person) => String(person.unit_id) === bookingForm.unitId).map((person) => (
                            <option key={person.id} value={person.id} disabled={bookingForm.bookingType === 'self_drive' && !person.self_driving_eligible}>
                              {person.name}{person.self_driving_eligible ? '（具自駕資格）' : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="form-field">
                        <span className="field-label">出車時間 <b>*</b></span>
                        <input className="form-control" type="datetime-local" name="startTime" value={bookingForm.startTime} onChange={updateBookingField} required />
                      </label>
                      <label className="form-field">
                        <span className="field-label">預計還車時間 <b>*</b></span>
                        <input className="form-control" type="datetime-local" name="endTime" value={bookingForm.endTime} onChange={updateBookingField} min={bookingForm.startTime || undefined} required />
                      </label>
                      <label className="form-field">
                        <span className="field-label">出發地 <b>*</b></span>
                        <input className="form-control" name="departureLocation" value={bookingForm.departureLocation} onChange={updateBookingField} placeholder="例如：機關大門" maxLength="120" required />
                      </label>
                      <label className="form-field">
                        <span className="field-label">目的地 <b>*</b></span>
                        <input className="form-control" name="destination" value={bookingForm.destination} onChange={updateBookingField} placeholder="請填寫目的地" maxLength="120" required />
                      </label>
                      <label className="form-field">
                        <span className="field-label">用車事由 <b>*</b></span>
                        <input className="form-control" name="purpose" value={bookingForm.purpose} onChange={updateBookingField} placeholder="例如：業務會議" maxLength="160" required />
                      </label>
                      <label className="form-field">
                        <span className="field-label">乘車人數 <b>*</b></span>
                        <input className="form-control" type="number" name="passengerCount" value={bookingForm.passengerCount} onChange={updateBookingField} min="1" max="100" required />
                      </label>
                      <label className="form-field">
                        <span className="field-label">聯絡電話 <b>*</b></span>
                        <input className="form-control" type="tel" name="contactPhone" value={bookingForm.contactPhone} onChange={updateBookingField} placeholder="請填寫聯絡電話" maxLength="30" required />
                      </label>
                      <label className="form-field form-field-wide">
                        <span className="field-label">備註</span>
                        <textarea className="form-control" name="notes" value={bookingForm.notes} onChange={updateBookingField} placeholder="其他行程需求（選填）" rows="2" maxLength="500" />
                      </label>
                    </div>
                    {bookingForm.bookingType === 'self_drive' && <p className="eligibility-note">自駕申請人必須具備系統登錄的自駕資格。</p>}
                    <div className="form-footer">
                      <span>送出後案件會進入待處理清單。</span>
                      <button className="primary-action" type="submit" disabled={savingBooking || loading || !units.length || !persons.length}>
                        <Send size={15} />{savingBooking ? '送出中…' : '送出預約'}
                      </button>
                    </div>
                  </form>
                </section>
              )}
              <section className="content-panel full-panel request-list-panel">
                <div className="panel-heading"><div><p className="panel-kicker">ALL REQUESTS</p><h2>預約案件 <span className="heading-count">{filteredRequests.length}</span></h2></div></div>
                {loading ? <div className="loading-lines"><span /><span /><span /></div> : filteredRequests.length ? (
                  <div className="table-responsive"><table className="data-table full-table">
                    <thead><tr><th>案件編號 / 單位</th><th>用車人</th><th>用車時間</th><th>行程</th><th>方式</th><th>狀態</th><th>操作</th></tr></thead>
                    <tbody>{filteredRequests.map((request) => <tr key={request.id}>
                      <td><strong className="primary-cell">{request.requestNo}</strong><span className="secondary-cell">{request.correctionReason || request.correction_reason || request.cancellation_reason || request.unit_name || request.unitName || '未提供單位'}</span></td>
                      <td>{request.created_by_name || '—'}</td>
                      <td>{formatDate(request.startTime)}</td>
                      <td className="route-cell">{request.departureLocation} <ChevronRight size={13} /> {request.destination}</td>
                      <td>{request.bookingType === 'self_drive' ? '自駕' : '派駕'}</td>
                      <td><StatusBadge status={request.status} /></td>
                      <td><div className="dispatch-inline-actions">
                        {canOperateFleet && ['submitted', 'pending'].includes(request.status) && <button className="trip-action-button" type="button" onClick={() => { const reason = window.prompt('請填寫退回補正原因'); if (reason?.trim()) requestAction(request, 'status', { status: 'pending_correction', correctionReason: reason }); }}>退回補正</button>}
                        {['applicant', 'unit_clerk'].includes(roleCode) && request.status === 'pending_correction' && <button className="trip-action-button" type="button" onClick={() => editCorrection(request)}>修改並重送</button>}
                        {['applicant', 'unit_clerk'].includes(roleCode) && ['submitted', 'pending', 'pending_correction', 'approved', 'assigned'].includes(request.status) && <button className="trip-action-button return-action" type="button" onClick={() => { const reason = window.prompt('請填寫取消原因'); if (reason?.trim()) requestAction(request, 'cancel', { reason }); }}>取消</button>}
                        {request.status === 'cancellation_requested' && canOperateFleet && <><button className="trip-action-button" type="button" onClick={() => { const reason = window.prompt('審核說明（同意）'); if (reason?.trim()) requestAction(request, 'review', { decision: 'approve', reason }); }}>同意取消</button><button className="trip-action-button return-action" type="button" onClick={() => { const reason = window.prompt('請填寫不同意原因'); if (reason?.trim()) requestAction(request, 'review', { decision: 'reject', reason }); }}>不同意</button></>}
                      </div></td>
                    </tr>)}</tbody>
                  </table></div>
                ) : <EmptyState title="找不到預約案件" message={search ? '試試其他搜尋文字。' : '目前尚無預約資料。'} />}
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
                      return (
                        <article className="dispatch-request-item" key={request.id}>
                          <div className="dispatch-request-summary">
                            <div className="dispatch-request-info">
                              <strong>{request.requestNo}</strong>
                              <span>{request.unit_name || '未提供單位'} · {request.created_by_name || '申請人'} · {isSelfDrive ? '自駕' : '機關派駕'}</span>
                              <span>{formatDate(request.startTime)} 至 {formatDate(request.endTime)}</span>
                            </div>
                            <div className="dispatch-request-route"><span>{request.departureLocation}</span><ChevronRight size={14} /><strong>{request.destination}</strong></div>
                            <StatusBadge status={request.status} />
                            <button className="primary-action" type="button" onClick={() => isExpanded ? setAssigningRequestId(null) : openDispatchForm(request)}>
                              {isExpanded ? <X size={15} /> : <Truck size={15} />}{isExpanded ? '取消' : '安排派車'}
                            </button>
                          </div>
                          {isExpanded && (
                            <form className="dispatch-assignment-form" onSubmit={(event) => submitDispatch(event, request)}>
                              {dispatchError && <div className="form-error" role="alert"><CircleAlert size={16} />{dispatchError}</div>}
                              {(!availableVehicles.length || (!isSelfDrive && !activeDrivers.length)) && (
                                <div className="form-notice">
                                  {!availableVehicles.length ? '目前沒有可用車輛，請先到基礎資料登錄或確認車輛狀態。' : '目前沒有可派駕駛，請先到基礎資料建立具駕駛身分的人員。'}
                                </div>
                              )}
                              <div className="dispatch-form-grid">
                                <label className="form-field">
                                  <span className="field-label">指派車輛 <b>*</b></span>
                                  <select className="form-select" value={dispatchForm.vehicleId} onChange={(event) => setDispatchForm((current) => ({ ...current, vehicleId: event.target.value }))} required disabled={!availableVehicles.length}>
                                    <option value="">請選擇可用車輛</option>
                                    {availableVehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate_no} · {vehicle.seats} 人座</option>)}
                                  </select>
                                </label>
                                {isSelfDrive ? (
                                  <div className="form-field">
                                    <span className="field-label">駕駛</span>
                                    <div className="assignment-driver-note">自駕申請人：{request.created_by_name || '申請人'}</div>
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
                                <button className="primary-action" type="submit" disabled={savingDispatch || !availableVehicles.length || (!isSelfDrive && !activeDrivers.length)}>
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
              <div><p className="panel-kicker">MASTER DATA</p><h2 id="edit-dialog-title">編輯{({ unit: '單位', person: '人員', vehicle: '車輛', account: '帳號' })[editingRecord.type]}</h2></div>
              <button className="icon-button" type="button" title="關閉" aria-label="關閉編輯視窗" onClick={() => setEditingRecord(null)}><X size={16} /></button>
            </div>
            {entityMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{entityMessage.error}</div>}
            <form className="edit-form" onSubmit={saveEntityEdit}>
              <div className="edit-form-grid">
                {editingRecord.type === 'unit' && <>
                  <label className="form-field"><span className="field-label">單位代碼 <b>*</b></span><input className="form-control" value={entityForm.code || ''} onChange={(event) => setEntityForm((current) => ({ ...current, code: event.target.value }))} maxLength="30" required /></label>
                  <label className="form-field"><span className="field-label">單位名稱 <b>*</b></span><input className="form-control" value={entityForm.name || ''} onChange={(event) => setEntityForm((current) => ({ ...current, name: event.target.value }))} maxLength="100" required /></label>
                  <label className="form-field"><span className="field-label">單位類型 <b>*</b></span><select className="form-select" value={entityForm.unitType || 'department'} onChange={(event) => setEntityForm((current) => ({ ...current, unitType: event.target.value }))}><option value="department">機關 / 處室</option><option value="division">科 / 組</option><option value="office">其他單位</option></select></label>
                  <label className="form-field"><span className="field-label">上層單位</span><select className="form-select" value={entityForm.parentUnitId || ''} onChange={(event) => setEntityForm((current) => ({ ...current, parentUnitId: event.target.value }))}><option value="">無（最上層）</option>{units.filter((unit) => Number(unit.id) !== Number(editingRecord.id)).map((unit) => <option key={unit.id} value={unit.id}>{unit.name}{unit.status === 'disabled' ? '（已停用）' : ''}</option>)}</select></label>
                </>}
                {editingRecord.type === 'person' && <>
                  <label className="form-field"><span className="field-label">姓名 <b>*</b></span><input className="form-control" value={entityForm.name || ''} onChange={(event) => setEntityForm((current) => ({ ...current, name: event.target.value }))} maxLength="80" required /></label>
                  <label className="form-field"><span className="field-label">所屬單位 <b>*</b></span><select className="form-select" value={entityForm.unitId || ''} onChange={(event) => setEntityForm((current) => ({ ...current, unitId: event.target.value }))} required>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}{unit.status === 'disabled' ? '（已停用）' : ''}</option>)}</select></label>
                  <label className="form-field"><span className="field-label">聯絡電話</span><input className="form-control" type="tel" value={entityForm.phone || ''} onChange={(event) => setEntityForm((current) => ({ ...current, phone: event.target.value }))} maxLength="30" /></label>
                  <label className="form-field"><span className="field-label">電子郵件</span><input className="form-control" type="email" value={entityForm.email || ''} onChange={(event) => setEntityForm((current) => ({ ...current, email: event.target.value }))} maxLength="160" /></label>
                  <div className="master-options edit-options"><label className="check-option"><input type="checkbox" checked={Boolean(entityForm.isDriver)} onChange={(event) => setEntityForm((current) => ({ ...current, isDriver: event.target.checked }))} /><span>可擔任公務駕駛</span></label><label className="check-option"><input type="checkbox" checked={Boolean(entityForm.selfDrivingEligible)} onChange={(event) => setEntityForm((current) => ({ ...current, selfDrivingEligible: event.target.checked }))} /><span>具自駕資格</span></label></div>
                </>}
                {editingRecord.type === 'vehicle' && <>
                  <label className="form-field"><span className="field-label">車牌號碼 <b>*</b></span><input className="form-control" value={entityForm.plateNo || ''} onChange={(event) => setEntityForm((current) => ({ ...current, plateNo: event.target.value }))} maxLength="20" required /></label>
                  <label className="form-field"><span className="field-label">車輛編號</span><input className="form-control" value={entityForm.vehicleNo || ''} onChange={(event) => setEntityForm((current) => ({ ...current, vehicleNo: event.target.value }))} maxLength="30" /></label>
                  <label className="form-field"><span className="field-label">車種 <b>*</b></span><select className="form-select" value={entityForm.vehicleType || 'car'} onChange={(event) => setEntityForm((current) => ({ ...current, vehicleType: event.target.value }))}><option value="car">轎車</option><option value="van">廂型車</option><option value="minibus">小型巴士</option><option value="bus">大型巴士</option><option value="other">其他</option></select></label>
                  <label className="form-field"><span className="field-label">座位數 <b>*</b></span><input className="form-control" type="number" min="1" max="100" value={entityForm.seats || ''} onChange={(event) => setEntityForm((current) => ({ ...current, seats: event.target.value }))} required /></label>
                  <label className="form-field"><span className="field-label">保管單位 <b>*</b></span><select className="form-select" value={entityForm.ownerUnitId || ''} onChange={(event) => setEntityForm((current) => ({ ...current, ownerUnitId: event.target.value }))} required>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}{unit.status === 'disabled' ? '（已停用）' : ''}</option>)}</select></label>
                </>}
                {editingRecord.type === 'account' && <>
                  <label className="form-field"><span className="field-label">帳號名稱 <b>*</b></span><input className="form-control" value={entityForm.username || ''} onChange={(event) => setEntityForm((current) => ({ ...current, username: event.target.value }))} maxLength="60" required /></label>
                  <label className="form-field"><span className="field-label">電子郵件 <b>*</b></span><input className="form-control" type="email" value={entityForm.email || ''} onChange={(event) => setEntityForm((current) => ({ ...current, email: event.target.value }))} maxLength="120" required /></label>
                  <label className="form-field"><span className="field-label">角色 <b>*</b></span><select className="form-select" value={entityForm.roleId || ''} onChange={(event) => setEntityForm((current) => ({ ...current, roleId: event.target.value }))} required>{roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}</select></label>
                  <label className="form-field"><span className="field-label">關聯人員</span><select className="form-select" value={entityForm.personId || ''} onChange={(event) => setEntityForm((current) => ({ ...current, personId: event.target.value }))}><option value="">不關聯人員</option>{activePersons.map((person) => <option key={person.id} value={person.id}>{person.name} · {person.unit_name || '未分類'}</option>)}</select></label>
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
