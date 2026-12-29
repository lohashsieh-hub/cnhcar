import { Fragment, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ExcelJS from 'exceljs';
import {
  Activity,
  Archive,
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
  Database,
  DollarSign,
  Fuel,
  Filter,
  History,
  KeyRound,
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
import DailyItinerarySettings from './DailyItinerarySettings.jsx';
import SystemAdminBackups from './SystemAdminBackups.jsx';
import {
  addCalendarDays,
  calendarDateLabel,
  calendarTimeLabel,
  getCalendarRange,
  parseTaipeiInstant,
  selectCalendarDispatches,
} from './dispatchCalendar.js';
import { getCarpoolDispatchCandidates, shouldShowExecutionCreateCandidate } from './executionCandidates.js';
import { applyDriverReportMileage, buildDispatchOrderReportRows, buildDriverReportRows, deduplicateSharedLegMileages, filterReportRowsByDateRange, getDispatchLocationDetails, getOvertimeDispatchDetail, getReportExportColumns, getReportExportRows, getSharedLegMileageGroup, getSharedLegMileageRepresentatives, mergeDispatchOrderReportRows, reportExportColumns } from './executionReport.js';
import { sortMedicalInstitutions } from './medicalInstitutionSort.js';
import { getAutomaticDispatchTransportFee } from './transportFee.js';
import SessionTimeout from './SessionTimeout.jsx';
import { TimeInput, TimeRangeInput } from './TimeInput.jsx';
import { formatTaipeiClock as formatClock, normalizeClockRangeInput } from './timeInput.js';
import dispatchPrintLayout from './dispatch-template-layout.json';
const navigation = [
  { id: 'overview', label: '營運總覽', icon: LayoutDashboard },
  { id: 'requests', label: '派車單', icon: CalendarDays },
  { id: 'dispatches', label: '派車安排', icon: Truck },
  { id: 'executions', label: '執行單', icon: Route },
  { id: 'dispatch-history', label: '派車異動', icon: History },
  { id: 'driver-leave', label: '駕駛請假', icon: CalendarDays },
  { id: 'driver-overtime', label: '駕駛加班', icon: Clock3 },
  { id: 'driver-attendance', label: '駕駛差勤', icon: Activity },
  { id: 'reports', label: '營運報表', icon: Activity },
  { id: 'master-data', label: '基礎資料設定1', icon: Building2 },
  { id: 'master-data-2', label: '基礎資料設定2', icon: Building2 },
  { id: 'system-admin', label: '系統管理', icon: Database },
];
const statusLabels = {
  pending_assignment: '\u5f85\u5b89\u6392\u6d3e\u8eca',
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
  voided: '已作廢',
  rejected: '未派成',
};
const driverRecordStatusLabels = { pending: '待審核', approved: '已核准', rejected: '已退回', cancelled: '已取消' };
function DateTimeSelect({ value = '', onChange, readOnly = false }) {
  const [date = '', time = ''] = (value || '').split('T');
  const publish = (nextDate, nextTime) => onChange(nextDate ? `${nextDate}T${nextTime}` : '');
  if (readOnly) { const displayed = getTaipeiDocumentDateTime(value); return <input className="form-control" value={value ? `${formatRocDate(displayed.date)} ${displayed.time}` : ''} readOnly />; }
  return <div className="date-time-field"><div className="date-time-select"><RocDatePicker value={date} onChange={(nextDate) => publish(nextDate, time)} required />
    <TimeInput value={time} required ariaLabel="時間" onChange={(nextTime) => publish(date, nextTime)} />
  </div></div>;
}
function getTaipeiDocumentDateTime(value) {
  if (!value) return { date: '', time: '' };
  if (value instanceof Date) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(value);
    const part = (type) => parts.find((item) => item.type === type)?.value || '';
    return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
  }
  const text = String(value);
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text);
  if (!hasTimezone) {
    const match = text.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/);
    return match ? { date: match[1], time: match[2] || '' } : { date: text.slice(0, 10), time: '' };
  }
  const parsed = parseTaipeiInstant(text);
  if (Number.isNaN(parsed.getTime())) return { date: text.slice(0, 10), time: text.slice(11, 16) };
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(parsed);
  const part = (type) => parts.find((item) => item.type === type)?.value || '';
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
}
function formatRocDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${Number(match[1]) - 1911}/${match[2]}/${match[3]}` : value || '—';
}
function CurrentDateTime({ className = 'today-date' }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const date = formatRocDate(getTaipeiDocumentDateTime(now).date);
  const time = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(now);
  return <time className={className} dateTime={now.toISOString()}>{date} {time}</time>;
}
function formatRocDateSlash(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${Number(match[1]) - 1911}/${Number(match[2])}/${Number(match[3])}` : '—';
}
function formatRocDateInput(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${Number(match[1]) - 1911}/${Number(match[2])}/${Number(match[3])}` : '';
}
function parseRocDate(value) {
  const match = String(value || '').trim().match(/^(?:民國\s*)?(\d{1,4})\s*(?:年|[./-])\s*(\d{1,2})\s*(?:月|[./-])\s*(\d{1,2})\s*日?$/);
  if (!match) return '';
  const enteredYear = Number(match[1]);
  const year = enteredYear < 1000 ? enteredYear + 1911 : enteredYear;
  const month = Number(match[2]); const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
function RocDatePicker({ value = '', onChange, required = false, ariaLabel = '選擇日期' }) {
  const rootRef = useRef(null); const popupRef = useRef(null); const inputRef = useRef(null);
  const [text, setText] = useState(formatRocDateInput(value));
  const [editing, setEditing] = useState(false);
  const initial = value ? new Date(`${value}T00:00:00`) : new Date();
  const [viewMonth, setViewMonth] = useState(new Date(initial.getFullYear(), initial.getMonth(), 1));
  const [open, setOpen] = useState(false); const [popupPosition, setPopupPosition] = useState({ top: 0, left: 0 });
  useEffect(() => { if (!editing) setText(formatRocDateInput(value)); if (value) setViewMonth(new Date(`${value}T00:00:00`)); }, [value, editing]);
  useEffect(() => {
    if (!open) return undefined;
    const placePopup = () => { const rect = rootRef.current?.getBoundingClientRect(); if (rect) setPopupPosition({ top: Math.min(rect.bottom + 5, window.innerHeight - 320), left: Math.min(rect.left, window.innerWidth - 292) }); };
    const onOutside = (event) => { if (!rootRef.current?.contains(event.target) && !popupRef.current?.contains(event.target)) { setOpen(false); setEditing(false); setText(formatRocDateInput(value)); } };
    placePopup(); document.addEventListener('pointerdown', onOutside); window.addEventListener('resize', placePopup); window.addEventListener('scroll', placePopup, true);
    return () => { document.removeEventListener('pointerdown', onOutside); window.removeEventListener('resize', placePopup); window.removeEventListener('scroll', placePopup, true); };
  }, [open, value]);
  const publishText = (nextText) => {
    setText(nextText);
    const parsed = parseRocDate(nextText);
    inputRef.current?.setCustomValidity(!nextText || parsed ? '' : '請輸入有效日期，例如 115/12/10');
    onChange(parsed);
    if (parsed) setViewMonth(new Date(`${parsed}T00:00:00`));
  };
  const chooseDate = (date) => { const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; setText(formatRocDateInput(iso)); setEditing(false); inputRef.current?.setCustomValidity(''); onChange(iso); setViewMonth(new Date(date.getFullYear(), date.getMonth(), 1)); setOpen(false); };
  const monthYear = viewMonth.getFullYear(); const monthIndex = viewMonth.getMonth();
  const firstWeekday = new Date(monthYear, monthIndex, 1).getDay();
  const calendarCells = Array.from({ length: 42 }, (_, index) => new Date(monthYear, monthIndex, index - firstWeekday + 1));
  const selected = value ? new Date(`${value}T00:00:00`) : null;
  const calendar = open && typeof document !== 'undefined' ? createPortal(<div className="roc-calendar-popover" ref={popupRef} role="dialog" aria-label="日期選擇器" style={{ top: popupPosition.top, left: popupPosition.left }}>
    <div className="roc-calendar-heading"><button type="button" aria-label="上一個月" onClick={() => setViewMonth(new Date(monthYear, monthIndex - 1, 1))}><ChevronLeft size={16} /></button><strong>{monthYear - 1911}年{monthIndex + 1}月</strong><button type="button" aria-label="下一個月" onClick={() => setViewMonth(new Date(monthYear, monthIndex + 1, 1))}><ChevronRight size={16} /></button></div>
    <div className="roc-calendar-grid" role="grid">{['日', '一', '二', '三', '四', '五', '六'].map((day) => <span className="roc-calendar-weekday" key={day}>{day}</span>)}{calendarCells.map((day) => { const isCurrentMonth = day.getMonth() === monthIndex; const isSelected = selected && day.toDateString() === selected.toDateString(); return <button type="button" role="gridcell" aria-selected={Boolean(isSelected)} className={`${isCurrentMonth ? '' : 'outside-month'} ${isSelected ? 'selected' : ''}`} key={day.toISOString()} onClick={() => chooseDate(day)}>{day.getDate()}</button>; })}</div>
  </div>, document.body) : null;
  return <><div className="roc-date-input-wrap" ref={rootRef}><input ref={inputRef} className="form-control roc-date-input" type="text" inputMode="numeric" autoComplete="off" aria-label={ariaLabel} placeholder="年／月／日" value={text} onFocus={() => { setEditing(true); setOpen(true); }} onKeyDown={(event) => { if (event.key === 'Escape') { setOpen(false); setEditing(false); setText(formatRocDateInput(value)); } }} onChange={(event) => publishText(event.target.value)} required={required} /><CalendarDays size={15} className="roc-date-input-icon" aria-hidden="true" /></div>{calendar}</>;
}

const vehicleTypeOptions = ['復康巴士', '救護車', '電動車', '8人座', '1+12人座中巴', '2+8人座中巴', '機車'];
const vehicleStatusOptions = [
  ['available', '啟用'],
  ['maintenance', '維修'],
  ['disabled', '停用'],
];
const bookingCategories = [
  ['emergency_outbound', '急診-去'],
  ['emergency_return', '急診-回'],
  ['outpatient', '門診'],
  ['discharge', '出院'],
  ['official_business', '公差'],
  ['daycare', '日照'],
];
const bookingCategoryLabels = Object.fromEntries(bookingCategories);
const dailyItineraryLabels = { pickup: '接日照', dropoff: '送日照' };
function getRequestCategoryCode(request) {
  return request?.requestCategory || request?.request_category || '';
}
function getRequestCategoryLabel(request) {
  const category = getRequestCategoryCode(request);
  const legacyCategory = bookingCategories.find(([, label]) => label === request?.purpose)?.[1];
  return bookingCategoryLabels[category] || legacyCategory || '';
}
function getRequestBusinessReason(request) {
  const dailyItineraryType = request?.dailyItineraryType || request?.daily_itinerary_type;
  if (dailyItineraryType) return dailyItineraryLabels[dailyItineraryType] || '';
  if (!['official_business', 'daycare'].includes(getRequestCategoryCode(request))) return '';
  return request?.businessReason || request?.business_reason || '';
}
function getDispatchSubject(requests) {
  const dailyItineraryType = requests.find((request) => request.dailyItineraryType || request.daily_itinerary_type)?.dailyItineraryType
    || requests.find((request) => request.dailyItineraryType || request.daily_itinerary_type)?.daily_itinerary_type;
  if (dailyItineraryType) return dailyItineraryLabels[dailyItineraryType] || '';
  const officialBusiness = requests.find((request) => getRequestCategoryCode(request) === 'official_business');
  if (officialBusiness) return getRequestBusinessReason(officialBusiness) || '';
  return [...new Set(requests
    .map((request) => request.residentName || request.resident_name || request.passengerName || request.passenger_name)
    .filter(Boolean))].join('、');
}
function getExecutionDispatchLabel(dispatch) {
  const residents = (dispatch.residentNames || []).join('、');
  const subject = dispatch.subject && dispatch.subject !== residents ? dispatch.subject : '';
  const startTime = getTaipeiDocumentDateTime(dispatch.scheduledStartTime).time;
  const endTime = getTaipeiDocumentDateTime(dispatch.scheduledEndTime).time;
  return [
    dispatch.requestNo || `派車單 #${dispatch.dispatchId}`,
    residents || subject,
    residents && subject ? subject : '',
    dispatch.destination,
    startTime && endTime ? `${startTime}–${endTime}` : '',
  ].filter(Boolean).join(' · ');
}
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
  requestCategory: '',
  caseNo: '',
  residentName: '',
  medicalInstitutionId: '',
  otherMedicalInstitutionName: '',
  paymentType: '',
  businessReason: '',
  destination: '',
  notes: '',
};
const emptyUnitForm = { name: '' };
const emptyPersonForm = { name: '', driverSource: 'internal' };
const emptyVehicleForm = { plateNo: '', vehicleType: '', seats: '5', status: 'available' };
const emptyDispatchForm = { vehicleId: '', driverPersonId: '', scheduledStartTime: '', scheduledEndTime: '', notes: '' };
const emptyExecutionCreateForm = () => ({ dispatchId: '' });
const emptyDriverLeaveForm = () => ({ driverPersonId: '', leaveType: '特休', leaveDate: '', leaveHours: '', startTime: '', endTime: '', substitutePersonId: '' });
const emptyDriverOvertimeForm = () => ({ driverPersonId: '', overtimeType: '平日加班', workDate: '', hours: '', startTime: '', endTime: '', reason: '', executionId: '', dispatchId: '' });
const emptyReportFilter = () => ({ startDate: '', endDate: '', unitId: 'all', keyword: '' });
function getExecutionDispatchChoices(execution, driverPersonId, workDate) {
  const matchingLegs = (execution?.legs || []).filter((leg) =>
    (!driverPersonId || Number(leg.driverPersonId) === Number(driverPersonId))
      && (!workDate || String(leg.scheduledStartTime || '').slice(0, 10) === workDate));
  return [...new Map(matchingLegs.flatMap((leg) => leg.dispatches || [])
    .map((dispatch) => [String(dispatch.id || dispatch.dispatchId), dispatch])).values()];
}
function getOvertimeDispatchLabel(dispatch) {
  const residents = [...new Set((dispatch.requests || [])
    .map((request) => request.residentName || request.resident_name || request.passengerName || request.passenger_name)
    .filter(Boolean))].join('、');
  return [dispatch.requestNo || `派車單 #${dispatch.id || dispatch.dispatchId}`, residents, dispatch.destination].filter(Boolean).join(' · ');
}
async function downloadReportWorkbook(fileName, sheets) {
  const workbook = new ExcelJS.Workbook();
  const reportStartClock = (row) => {
    const value = String(row.tripTime || row.actualTripTime || row.startTime || '');
    return value.match(/\d{1,2}:\d{2}/)?.[0] || '';
  };
  sheets.forEach(({ title, columns, rows }) => {
    const sheet = workbook.addWorksheet(title.slice(0, 31), { views: [{ state: 'frozen', ySplit: 2 }] });
    sheet.columns = columns.map((column) => ({ key: column.key, width: column.width || 18, style: column.numFmt ? { numFmt: column.numFmt } : undefined }));
    sheet.mergeCells(1, 1, 1, columns.length);
    const titleCell = sheet.getCell(1, 1);
    titleCell.value = title;
    titleCell.font = { bold: true, size: 14, color: { argb: 'FF183B56' } };
    titleCell.alignment = { vertical: 'middle' };
    sheet.getRow(1).height = 26;
    const header = sheet.getRow(2);
    header.values = columns.map((column) => column.header);
    header.height = 24;
    header.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FF17324D' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9EEF6' } };
      cell.border = { bottom: { style: 'thin', color: { argb: 'FF8CA7B5' } } };
      cell.alignment = { vertical: 'middle', wrapText: true };
    });
    const sortedRows = [...rows].sort((first, second) => {
      const dateCompare = String(first.date || '').localeCompare(String(second.date || ''), 'en');
      if (dateCompare) return dateCompare;
      const timeCompare = reportStartClock(first).localeCompare(reportStartClock(second), 'en', { numeric: true });
      if (timeCompare) return timeCompare;
      const firstNo = first.dispatchNos || first.executionNo || '';
      const secondNo = second.dispatchNos || second.executionNo || '';
      return String(firstNo).localeCompare(String(secondNo), 'en', { numeric: true });
    });
    sortedRows.forEach((row) => sheet.addRow(columns.map((column) => column.key === 'date' && row[column.key] ? formatRocDate(String(row[column.key]).slice(0, 10)) : row[column.key] ?? '')));
    sheet.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: columns.length } };
  });
  const bytes = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}
function PublicBookingForm() {
  const [options, setOptions] = useState({ units: [], medicalInstitutions: [], vehicles: [], vehicleTypes: vehicleTypeOptions });
  const [values, setValues] = useState(emptyBookingForm);
  const [pageMode, setPageMode] = useState('home');
  const [lookupMode, setLookupMode] = useState(false);
  const [lookupForm, setLookupForm] = useState({ requestNo: '', requestDate: '', useDate: '', unitId: '', requesterName: '' });
  const [lookupRequests, setLookupRequests] = useState([]);
  const [lookupError, setLookupError] = useState('');
  const [correctionRequest, setCorrectionRequest] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [submittedRequest, setSubmittedRequest] = useState(null);
  useEffect(() => { fetch('/api/public/booking-options').then(async (response) => { if (!response.ok) throw new Error('無法載入派車單選項'); const data = await response.json(); setOptions({ ...data, medicalInstitutions: sortMedicalInstitutions(data.medicalInstitutions || []) }); }).catch((failure) => setError(failure.message)); }, []);
  const medicalCategory = medicalCategoryCodes.has(values.requestCategory);
  const locationCategory = ['official_business', 'daycare'].includes(values.requestCategory);
  const selectedMedicalInstitution = options.medicalInstitutions.find((item) => String(item.id) === String(values.medicalInstitutionId));
  const otherMedicalInstitutionSelected = medicalCategory && selectedMedicalInstitution?.name === '其他';
  const updateValue = (event) => setValues((current) => ({ ...current, [event.target.name]: event.target.value }));
  async function lookupRequestsByFields(event) {
    event.preventDefault(); setLookupError(''); setLookupRequests([]);
    const params = new URLSearchParams();
    const requestNo = lookupForm.requestNo.trim();
    if (requestNo) params.set('requestNo', requestNo);
    else {
      const requestDate = lookupForm.requestDate.trim();
      const useDate = lookupForm.useDate.trim();
      const unitId = lookupForm.unitId.trim();
      const requesterName = lookupForm.requesterName.trim();
      if (!requestDate && !useDate && !unitId && !requesterName) {
        setLookupError('請輸入派車單號，或至少填寫申請日期、用車日期、單位、申請人姓名其中一項。');
        return;
      }
      if (requestDate) params.set('requestDate', requestDate);
      if (useDate) params.set('useDate', useDate);
      if (unitId) params.set('unitId', unitId);
      if (requesterName) params.set('requesterName', requesterName);
    }
    try {
      const response = await fetch(`/api/public/requests/lookup?${params.toString()}`);
      const result = await response.json().catch(() => []);
      if (!response.ok) throw new Error(result.message || '查詢失敗，請稍後再試。');
      setLookupRequests(result);
      if (!result.length) setLookupError('找不到符合的派車單，請確認輸入資料。');
    } catch (failure) { setLookupError(failure.message || '查詢失敗，請稍後再試。'); }
  }
  async function openCorrectionRecord(request) {
    setLookupError('');
    try {
      const response = await fetch(`/api/public/requests/${encodeURIComponent(request.requestNo)}/correction`);
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '此派車單目前無法補件。');
      const saved = result;
      const outbound = (saved.legs || []).find((leg) => leg.legType === 'outbound') || saved;
      const start = getTaipeiDocumentDateTime(outbound.startTime || saved.startTime);
      const end = getTaipeiDocumentDateTime(outbound.endTime || saved.endTime);
      setValues({
        ...emptyBookingForm, unitId:String(saved.unitId || ''), requesterName:saved.requesterName || '',
        selfDrive:saved.bookingType === 'self_drive' ? 'yes' : 'no', selfDriveDriverName:saved.selfDriveDriverName || '',
        hasInfectiousDisease:saved.hasInfectiousDisease ? 'yes' : 'no', useDate:start.date, startTime:start.time, endTime:end.time,
        requestedVehicleType:saved.requestedVehicleType || '', requestCategory:saved.requestCategory || '',
        caseNo:saved.caseNo || '', residentName:saved.residentName || '', medicalInstitutionId:String(saved.medicalInstitutionId || ''),
        otherMedicalInstitutionName: saved.medicalInstitutionName?.startsWith('其他-') ? saved.medicalInstitutionName.slice(3) : '',
        paymentType:saved.paymentType || '', businessReason:saved.businessReason || '', destination:saved.destination || '', notes:saved.notes || '',
      });
      setCorrectionRequest(saved); setLookupMode(false);
    } catch (failure) { setLookupError(failure.message || '無法開啟補件資料。'); }
  }
  async function submit(event) {
    event.preventDefault(); setSaving(true); setError(''); setMessage('');
    try {
      const categoryLabel = bookingCategories.find(([code]) => code === values.requestCategory)?.[1] || '';
      const bookingPayload = {
        unitId: Number(values.unitId), requesterName: values.requesterName.trim(),
        bookingType: values.selfDrive === 'yes' ? 'self_drive' : 'dispatch', selfDriveDriverName: values.selfDriveDriverName.trim(),
        hasInfectiousDisease: values.hasInfectiousDisease === 'yes', useDate: values.useDate,
        startTime: `${values.useDate} ${values.startTime}:00`, endTime: `${values.useDate} ${values.endTime}:00`,
        requestedVehicleType: values.requestedVehicleType, requestCategory: values.requestCategory,
        caseNo: ['official_business', 'daycare'].includes(values.requestCategory) ? '' : values.caseNo.trim(),
        purpose: categoryLabel, residentName: medicalCategory ? values.residentName.trim() : '',
        medicalInstitutionId: medicalCategory ? Number(values.medicalInstitutionId) : null,
        otherMedicalInstitutionName: medicalCategory && otherMedicalInstitutionSelected ? values.otherMedicalInstitutionName.trim() : '',
        paymentType: medicalCategory ? values.paymentType : null,
        businessReason: ['official_business', 'daycare'].includes(values.requestCategory) ? values.businessReason.trim() : '',
        destination: values.requestCategory === 'daycare' ? '市區' : values.destination.trim(),
        notes: values.notes.trim(),
      };
      const response = await fetch(correctionRequest
        ? `/api/public/requests/${encodeURIComponent(correctionRequest.requestNo)}/correction`
        : '/api/public/requests', {
        method: correctionRequest ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bookingPayload),
      });
      const responseText = await response.text();
      let result = null;
      if (responseText.trim()) {
        try { result = JSON.parse(responseText); } catch { /* Handle empty or non-JSON responses below. */ }
      }
      if (!response.ok) {
        const apiMessage = typeof result?.message === 'string' && result.message.trim() ? result.message : '';
        const fallbackMessage = response.status === 429
          ? '送出次數過多，請稍後再試。'
          : `派車單送出失敗（HTTP ${response.status}），請稍後再試。`;
        throw new Error(apiMessage || fallbackMessage);
      }
      const requestNo = result?.requestNo || result?.request_no
        || result?.request?.requestNo || result?.request?.request_no
        || result?.data?.requestNo || result?.data?.request_no
        || result?.data?.request?.requestNo || result?.data?.request?.request_no;
      if (!result || typeof result !== 'object' || !requestNo) {
        throw new Error('伺服器未回傳派車單確認資料。請先聯絡調度室確認是否已建立，避免重複送出。');
      }
      const requestData = result.request || result.data?.request || result.data || result;
      result = { ...requestData, requestNo };
      const selectedInstitutionName = options.medicalInstitutions.find((item) => Number(item.id) === Number(values.medicalInstitutionId))?.name || '';
      const enteredInstitutionName = values.otherMedicalInstitutionName.trim();
      const submittedInstitutionName = result.medicalInstitutionName || result.medical_institution_name || (selectedInstitutionName === '其他' && enteredInstitutionName ? `其他-${enteredInstitutionName}` : selectedInstitutionName);
      setSubmittedRequest({ request: result, values: { ...values }, unitName: options.units.find((unit) => Number(unit.id) === Number(values.unitId))?.name || '', medicalInstitutionName: submittedInstitutionName, vehicles: options.vehicles || [], corrected: Boolean(correctionRequest) });
      setMessage(correctionRequest ? `補件已送出，派車單號：${result.requestNo}。` : `派車單已建立，單號：${result.requestNo}。可列印後進行紙本簽核。`);
      setValues(emptyBookingForm);
      setCorrectionRequest(null);
    } catch (failure) {
      setError(failure instanceof TypeError ? '目前無法連線至派車系統，請確認網路後再重試。' : failure.message);
    } finally { setSaving(false); }
  }
  return <main className="auth-shell public-booking-screen"><section className={`content-panel booking-panel ${pageMode === 'home' ? 'booking-entry-screen' : ''}`} style={{ width: 'min(900px, 96vw)', margin: '32px auto', padding: 28 }}><CurrentDateTime className="public-current-date-time" /><p className="panel-kicker">DISPATCH ORDER</p><h1>{pageMode === 'home' ? '\u516c\u52d9\u8eca\u9810\u7d04' : submittedRequest ? (submittedRequest.corrected ? '\u88dc\u4ef6\u5b8c\u6210' : '\u6d3e\u8eca\u55ae\u7533\u8acb\u5b8c\u6210') : correctionRequest ? '\u88dc\u4ef6\u4fee\u6539' : lookupMode ? '\u67e5\u8a62\uff0f\u88dc\u4ef6' : '\u516c\u52d9\u8eca\u9810\u7d04\u586b\u5beb'}</h1><div className="booking-entry-actions"><button className="booking-entry-card" type="button" onClick={() => { setPageMode('new'); setLookupMode(false); }}><span className="booking-entry-icon"><Plus size={21} /></span>  <strong>{'\u65b0\u589e\u6d3e\u8eca\u55ae'}</strong><span>{'\u586b\u5beb\u8cc7\u6599\u4e26\u5efa\u7acb\u6d3e\u8eca\u55ae'}</span></button><button className="booking-entry-card" type="button" onClick={() => { setPageMode('lookup'); setLookupMode(true); }}><span className="booking-entry-icon"><Search size={20} /></span><strong>{'\u67e5\u8a62\uff0f\u88dc\u4ef6'}</strong><span>{'\u67e5\u8a62\u6d3e\u8eca\u55ae\u9032\u5ea6\u6216\u4fee\u6539\u9000\u56de\u6848\u4ef6'}</span></button><a className="booking-entry-card" href="/" aria-label="回後台管理系統，需登入"><span className="booking-entry-icon"><LayoutDashboard size={20} /></span><strong>回後台管理系統</strong><span>進入系統管理登入頁</span></a></div>{submittedRequest ? <div className="booking-confirmation"><p>{submittedRequest.corrected ? '補件已送出，管理人員會重新審核。' : '派車單已建立，請列印表單進行紙本簽核。'}</p><strong>{submittedRequest.request.requestNo}</strong><button className="primary-action public-print-button" type="button" onClick={() => window.print()}><Printer size={16} />列印派車單    </button></div> : lookupMode && !correctionRequest ? <div className="public-lookup-panel">
    <p>{'\u53ef\u4ee5\u4f7f\u7528\u6d3e\u8eca\u55ae\u865f\u67e5\u8a62\uff1b\u82e5\u6c92\u6709\u55ae\u865f\uff0c\u7533\u8acb\u65e5\u671f\u3001\u7528\u8eca\u65e5\u671f\u3001\u55ae\u4f4d\u3001\u7533\u8acb\u4eba\u59d3\u540d\u53ef\u4efb\u586b\u4e00\u9805\uff0c\u591a\u586b\u6703\u7e2e\u5c0f\u67e5\u8a62\u7bc4\u570d\u3002'}</p>
    <form className="form-grid" onSubmit={lookupRequestsByFields}>
      <label className="form-field form-field-wide"><span className="field-label">{'\u6d3e\u8eca\u55ae\u865f'}</span><input className="form-control" value={lookupForm.requestNo} onChange={(event)=>setLookupForm((current)=>({...current,requestNo:event.target.value}))} placeholder="A115-0001" /></label>
      <div className="form-field form-field-wide"><span className="field-label">{'\u6c92\u6709\u55ae\u865f\u6642\uff0c\u4f7f\u7528\u4e0b\u5217\u8cc7\u6599\u67e5\u8a62'}</span></div>
      <div className="form-field"><span className="field-label">{'\u7533\u8acb\u65e5\u671f'}</span><RocDatePicker value={lookupForm.requestDate} ariaLabel="申請日期" onChange={(requestDate)=>setLookupForm((current)=>({...current,requestDate}))} /></div>
      <div className="form-field"><span className="field-label">{'\u7528\u8eca\u65e5\u671f'}</span><RocDatePicker value={lookupForm.useDate} ariaLabel="用車日期" onChange={(useDate)=>setLookupForm((current)=>({...current,useDate}))} /></div>
      <label className="form-field"><span className="field-label">{'\u55ae\u4f4d'}</span><select className="form-select" value={lookupForm.unitId} onChange={(event)=>setLookupForm((current)=>({...current,unitId:event.target.value}))}><option value="">{'\u9078\u64c7\u55ae\u4f4d'}</option>{options.units.map((unit)=><option key={unit.id} value={unit.id}>{unit.name}</option>)}</select></label>
      <label className="form-field"><span className="field-label">{'\u7533\u8acb\u4eba\u59d3\u540d'}</span><input className="form-control" value={lookupForm.requesterName} onChange={(event)=>setLookupForm((current)=>({...current,requesterName:event.target.value}))} /></label>
      <div className="form-field form-field-wide inline-form-actions"><button className="primary-action" type="submit">{'\u67e5\u8a62\u6d3e\u8eca\u55ae'}</button>{lookupError&&<span className="form-error" role="alert">{lookupError}</span>}</div>
    </form>
    {!!lookupRequests.length && <div className="public-lookup-results">{lookupRequests.map((request) => {
      const category = getRequestCategoryLabel(request) || '\u2014';
      const residentReason = getRequestCategoryCode(request) === 'official_business'
        ? getRequestBusinessReason(request)
        : request.residentName || request.resident_name;
      const paymentType = ({ public: '\u516c\u8cbb', private: '\u81ea\u8cbb' })[request.paymentType] || '\u2014';
      const needsCorrection = request.status === 'pending_correction';
      const details = [
        ['\u7533\u8acb\u4eba', request.requesterName],
        ['\u55ae\u4f4d', request.unitName],
        ['\u9810\u8a08\u7528\u8eca\u6642\u9593', formatTaipeiInterval(request.startTime, request.endTime)],
        ['\u985e\u5225', category],
        ['\u5730\u9ede', request.destination],
        ['\u4f4f\u6c11\uff0f\u4e8b\u7531', residentReason],
        ['\u8eab\u5206', paymentType],
      ];
      return <article className="public-lookup-result" key={request.requestNo}>
        <header className="public-lookup-result-heading">
          <div><span>派車單號</span><strong>{request.requestNo}</strong></div>
          <div className="public-lookup-status"><span>案件狀態</span><StatusBadge status={request.status} /></div>
        </header>
        <dl className="public-lookup-detail-grid">
          {details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || '\u2014'}</dd></div>)}
        </dl>
        <div className={`public-lookup-correction ${needsCorrection ? 'needs-correction' : ''}`}>
          <div><span>補件狀態</span><strong>{needsCorrection ? '\u5f85\u88dc\u4ef6' : '\u76ee\u524d\u7121\u5f85\u88dc\u4ef6\u4e8b\u9805'}</strong>
            {needsCorrection && <p>{request.correctionReason || '\u672a\u63d0\u4f9b\u539f\u56e0'}</p>}
          </div>
          {needsCorrection && <button className="primary-action" type="button" onClick={() => openCorrectionRecord(request)}>{'\u4fee\u6539\u4e26\u91cd\u65b0\u9001\u51fa'}</button>}
        </div>
      </article>;
    })}</div>}
  </div> : <><p>填寫完成後即可送出並列印派車單，紙本簽核於線下辦理。</p>{correctionRequest && <><div className="form-notice">{'\u9000\u56de\u539f\u56e0：'}{correctionRequest.correctionReason}</div><button className="text-action" type="button" onClick={()=>{setCorrectionRequest(null);setLookupMode(true);}}>{'\u56de\u67e5\u8a62\u7d50\u679c'}</button></>}{error && <div className="form-error" role="alert">{error}</div>}<form className="booking-form" onSubmit={submit}><div className="form-grid">
    {medicalCategory ? <>
      <label className="form-field"><span className="field-label">申請人 <b>*</b></span><input className="form-control" name="requesterName" lang="zh-TW" inputMode="text" value={values.requesterName} onChange={updateValue} maxLength="80" required /></label>
      <label className="form-field"><span className="field-label">單位 <b>*</b></span><select className="form-select" name="unitId" value={values.unitId} onChange={updateValue} required><option value="">請選擇單位</option>{options.units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}</select></label>
      <label className="form-field"><span className="field-label">類別 <b>*</b></span><select className="form-select" name="requestCategory" value={values.requestCategory} onChange={(event) => setValues((current) => ({ ...current, requestCategory: event.target.value, caseNo: ['official_business', 'daycare'].includes(event.target.value) ? '' : current.caseNo, businessReason: ['official_business', 'daycare'].includes(event.target.value) ? current.businessReason : '', destination: event.target.value === 'daycare' ? '市區' : '', hasInfectiousDisease: 'no', residentName: '', medicalInstitutionId: '', paymentType: '' }))} required><option value="">請選擇類別</option>{bookingCategories.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>
      <label className="form-field"><span className="field-label">身分 <b>*</b></span><select className="form-select" name="paymentType" value={values.paymentType} onChange={updateValue} required><option value="">請選擇</option><option value="public">公費</option><option value="private">自費</option></select></label>
      <label className="form-field"><span className="field-label">住民案號 <b>*</b></span><input className="form-control" name="caseNo" value={values.caseNo} onChange={updateValue} maxLength="80" required /></label>
      <label className="form-field"><span className="field-label">住民姓名 <b>*</b></span><input className="form-control" name="residentName" lang="zh-TW" inputMode="text" value={values.residentName} onChange={updateValue} maxLength="80" required /></label>
      <label className="form-field"><span className="field-label">醫療院所 <b>*</b></span><select className="form-select" name="medicalInstitutionId" value={values.medicalInstitutionId} onChange={(event) => setValues((current) => ({ ...current, medicalInstitutionId: event.target.value, otherMedicalInstitutionName: '' }))} required><option value="">請選擇院所</option>{options.medicalInstitutions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className="form-field"><span className="field-label">傳染病 <b>*</b></span><select className="form-select" name="hasInfectiousDisease" value={values.hasInfectiousDisease} onChange={updateValue}><option value="no">否</option><option value="yes">是</option></select></label>
      {otherMedicalInstitutionSelected && <label className="form-field form-field-wide"><span className="field-label">其他院所名稱 <b>*</b></span><input className="form-control" name="otherMedicalInstitutionName" lang="zh-TW" inputMode="text" value={values.otherMedicalInstitutionName} onChange={updateValue} maxLength="120" required /></label>}
      <div className="form-field"><span className="field-label">用車日期 <b>*</b></span><RocDatePicker value={values.useDate} ariaLabel="用車日期" onChange={(useDate)=>setValues((current)=>({...current,useDate}))} required /></div>
      <label className="form-field"><span className="field-label">起始時間 <b>*</b></span><TimeInput value={values.startTime} required onChange={(startTime) => setValues((current) => ({ ...current, startTime, endTime: current.endTime && current.endTime < startTime ? '' : current.endTime }))} /></label>
      <label className="form-field"><span className="field-label">結束時間 <b>*</b></span><TimeInput value={values.endTime} required onChange={(endTime) => setValues((current) => ({ ...current, endTime }))} /></label>
      <label className="form-field"><span className="field-label">自駕 <b>*</b></span><select className="form-select" name="selfDrive" value={values.selfDrive} onChange={updateValue}><option value="no">否</option><option value="yes">是</option></select></label>
      <label className="form-field"><span className="field-label">車輛種類 <b>*</b></span><select className="form-select" name="requestedVehicleType" value={values.requestedVehicleType} onChange={updateValue} required><option value="">請選擇車種</option>{options.vehicleTypes.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
      {values.selfDrive === 'yes' && <label className="form-field form-field-wide"><span className="field-label">駕駛人 <b>*</b></span><input className="form-control" name="selfDriveDriverName" lang="zh-TW" inputMode="text" value={values.selfDriveDriverName} onChange={updateValue} maxLength="80" required /></label>}
    </> : <>
      <label className="form-field"><span className="field-label">申請人 <b>*</b></span><input className="form-control" name="requesterName" lang="zh-TW" inputMode="text" value={values.requesterName} onChange={updateValue} maxLength="80" required /></label>
      <label className="form-field"><span className="field-label">單位 <b>*</b></span><select className="form-select" name="unitId" value={values.unitId} onChange={updateValue} required><option value="">請選擇單位</option>{options.units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}</select></label>
      <label className="form-field"><span className="field-label">自駕 <b>*</b></span><select className="form-select" name="selfDrive" value={values.selfDrive} onChange={updateValue}><option value="no">否</option><option value="yes">是</option></select></label>
      {values.selfDrive === 'yes' && <label className="form-field"><span className="field-label">駕駛人 <b>*</b></span><input className="form-control" name="selfDriveDriverName" lang="zh-TW" inputMode="text" value={values.selfDriveDriverName} onChange={updateValue} maxLength="80" required /></label>}
      <label className="form-field"><span className="field-label">類別 <b>*</b></span><select className="form-select" name="requestCategory" value={values.requestCategory} onChange={(event) => setValues((current) => ({ ...current, requestCategory: event.target.value, caseNo: ['official_business', 'daycare'].includes(event.target.value) ? '' : current.caseNo, businessReason: ['official_business', 'daycare'].includes(event.target.value) ? current.businessReason : '', destination: event.target.value === 'daycare' ? '市區' : '', hasInfectiousDisease: 'no', residentName: '', medicalInstitutionId: '', paymentType: '' }))} required><option value="">請選擇類別</option>{bookingCategories.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>
      <label className="form-field"><span className="field-label">車輛種類 <b>*</b></span><select className="form-select" name="requestedVehicleType" value={values.requestedVehicleType} onChange={updateValue} required><option value="">請選擇車種</option>{options.vehicleTypes.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
      {values.requestCategory === 'official_business' && <><label className="form-field"><span className="field-label">事由 <b>*</b></span><input className="form-control" name="businessReason" lang="zh-TW" inputMode="text" value={values.businessReason} onChange={updateValue} maxLength="240" required /></label><label className="form-field"><span className="field-label">地點 <b>*</b></span><input className="form-control" name="destination" lang="zh-TW" inputMode="text" value={values.destination} onChange={updateValue} maxLength="160" required /></label></>}
      {values.requestCategory === 'daycare' && <><label className="form-field"><span className="field-label">事由 <b>*</b></span><select className="form-select" name="businessReason" value={values.businessReason} onChange={updateValue} required><option value="">請選擇接送日照事由</option><option value="接日照">接日照</option><option value="送日照">送日照</option></select></label><label className="form-field"><span className="field-label">地點 <b>*</b></span><input className="form-control" value="市區" readOnly /><input type="hidden" name="destination" value="市區" /></label></>}
      <div className="form-field"><span className="field-label">用車日期 <b>*</b></span><RocDatePicker value={values.useDate} ariaLabel="用車日期" onChange={(useDate)=>setValues((current)=>({...current,useDate}))} required /></div>
      <label className="form-field"><span className="field-label">起始時間 <b>*</b></span><TimeInput value={values.startTime} required onChange={(startTime) => setValues((current) => ({ ...current, startTime, endTime: current.endTime && current.endTime < startTime ? '' : current.endTime }))} /></label>
      <label className="form-field"><span className="field-label">結束時間 <b>*</b></span><TimeInput value={values.endTime} required onChange={(endTime) => setValues((current) => ({ ...current, endTime }))} /></label>
    </>}
    <label className="form-field form-field-wide"><span className="field-label">備註</span><textarea className="form-control" name="notes" lang="zh-TW" value={values.notes} onChange={updateValue} rows="2" maxLength="500" /></label>
    </div><button className="primary-action" type="submit" disabled={saving}>{saving ? '送出中…' : correctionRequest ? '送出補件' : '送出並建立派車單'}</button></form></>}</section>{pageMode !== 'home' && <nav className="booking-form-navigation" aria-label="Booking navigation"><button className="primary-action booking-nav-action" type="button" onClick={() => { setPageMode('new'); setLookupMode(false); setCorrectionRequest(null); setSubmittedRequest(null); setError(''); setValues(emptyBookingForm); }}>{'\u65b0\u589e\u6d3e\u8eca\u55ae'}</button>{pageMode === 'new' ? <button className="primary-action booking-nav-action" type="button" onClick={() => { setPageMode('lookup'); setLookupMode(true); setCorrectionRequest(null); setSubmittedRequest(null); setLookupError(''); }}>{'\u67e5\u8a62\uff0f\u88dc\u4ef6'}</button> : <button className="primary-action booking-nav-action" type="button" onClick={() => { setPageMode('new'); setLookupMode(false); setCorrectionRequest(null); setSubmittedRequest(null); setError(''); }}>{'\u65b0\u7533\u8acb'}</button>}<button className="primary-action booking-nav-action" type="button" onClick={() => { setPageMode('home'); setCorrectionRequest(null); setSubmittedRequest(null); setError(''); setLookupError(''); }}>{'\u8fd4\u516c\u52d9\u8eca\u9810\u7d04\u9996\u9801'}</button><a className="primary-action booking-nav-action booking-admin-link" href="/">回後台管理系統</a></nav>}{submittedRequest && <DispatchRequestPrint {...submittedRequest} />}</main>;
}
function DispatchRequestPrint({ request = {}, values = {}, unitName = '', medicalInstitutionName = '' }) {
  const requestCategory = values.requestCategory || getRequestCategoryCode(request);
  const category = bookingCategoryLabels[requestCategory] || getRequestCategoryLabel(request);
  const requestNo = request.requestNo || request.request_no || '';
  const getCellLayout = (cell) => {
    const layout = dispatchPrintLayout[cell];
    if (cell !== 'D7' || !layout || !dispatchPrintLayout.F7) return layout;
    const lastCell = dispatchPrintLayout.F7;
    return { ...layout, width: lastCell.x + lastCell.width - layout.x };
  };
  const fitFontSize = (text, cell) => {
    const layout = getCellLayout(cell);
    const preferredPt = layout?.fontSizePt || 12;
    if (!layout || typeof document === 'undefined') return `${preferredPt}pt`;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) return `${preferredPt}pt`;
    context.font = `${preferredPt}pt "DFKai-SB"`;
    const contentWidth = Math.max(1, layout.width - 9);
    const ratio = Math.min(1, contentWidth / Math.max(1, context.measureText(String(text)).width));
    return `${preferredPt * ratio}pt`;
  };
  const slots = [];
  const put = (key, cell, value, options = {}) => {
    if (value == null || value === '') return;
    const layout = getCellLayout(cell);
    if (!layout) return;
    slots.push(<span key={key} className="dispatch-paper-value" style={{ left: `${(layout.x + 4) / 794 * 100}%`, top: `${layout.y / 1123 * 100}%`, width: `${Math.max(0, layout.width - 8) / 794 * 100}%`, height: `${layout.height / 1123 * 100}%`, textAlign: options.center ? 'center' : 'left', fontSize: fitFontSize(value, cell) }}>{String(value)}</span>);
  };
  const requestStart = getTaipeiDocumentDateTime(request.startTime || request.start_time);
  const requestEnd = getTaipeiDocumentDateTime(request.endTime || request.end_time);
  const useDate = values.useDate || requestStart.date;
  const startTime = values.startTime || requestStart.time;
  const endTime = values.endTime || requestEnd.time;
  put('unit', 'B4', unitName || request.unit_name);
  put('request-no', 'D4', requestNo);
  put('requester', 'B5', values.requesterName || request.requester_name || request.created_by_name);
  put('self-drive', 'D5', values.selfDrive === 'yes' || request.bookingType === 'self_drive' ? '\u662f' : '\u5426');
  put('infectious', 'F5', values.hasInfectiousDisease === 'yes' || request.hasInfectiousDisease || request.has_infectious_disease ? '\u662f' : '\u5426');
  put('category', 'B6', category);
  put('case-no', 'D6', values.caseNo || request.caseNo || request.case_no);
  put('payment', 'F6', ({ public: '\u516c\u8cbb', private: '\u81ea\u8cbb' })[values.paymentType || request.paymentType || request.payment_type] || '');
  put('date', 'B7', formatRocDate(useDate));
  put('time', 'D7', `${startTime}${startTime && endTime ? '\u2013' : ''}${endTime}`);
  put('resident', 'B8', values.residentName || request.residentName || request.resident_name);
  put('institution', 'D8', medicalInstitutionName || request.medicalInstitutionName || request.medical_institution_name);
  put('reason', 'B9', requestCategory === 'official_business'
    ? values.businessReason || request.businessReason || request.business_reason
    : '');
  put('destination', 'B10', values.destination || request.destination);
  put('notes', 'B11', values.notes || request.notes);
  return <section className="dispatch-paper print-only"><img className="dispatch-paper-template" src="/dispatch-template.svg" alt="" />{slots}</section>;
}
function getSharedResidentNames(leg, excludedDispatchId = null) {
  return [...new Set((leg.dispatches || [])
    .filter((dispatch) => Number(dispatch.id || dispatch.dispatchId) !== Number(excludedDispatchId))
    .flatMap((dispatch) => (dispatch.requests || []).map((request) => request.residentName || request.resident_name || request.passengerName || request.passenger_name))
    .map((name) => String(name || '').trim()).filter(Boolean))].join('、');
}
function DispatchLocationDisplay({ dispatches }) {
  const locations = getDispatchLocationDetails(dispatches);
  if (!locations.length) return '—';
  return <div className="dispatch-location-list">{locations.map((location) => <div key={location.id}>
    <strong>{location.destination}{location.destinationChangeReason && ` 異動原因：${location.destinationChangeReason}`}</strong>
  </div>)}</div>;
}
function getDispatchesWithAutomaticFees(dispatches, leg, dispatchCandidates, vehicles) {
  return dispatches.map((dispatch) => dispatch.transportFeeManual ? dispatch : ({
    ...dispatch,
    transportFee: getAutomaticDispatchTransportFee(dispatch, leg, dispatches, dispatchCandidates, vehicles) ?? '',
  }));
}
function ExecutionPaperDetail(props) {
  const legs = props.execution.legs || [];
  if (legs.length !== 1 || legs[0].legType !== 'outbound') {
    return <section className="content-panel execution-legacy-unavailable" role="alert">
      <h2>無法顯示此執行單</h2>
      <p>此資料不是新版「一筆執行單代表一趟出車」格式，請使用測試資料重置後重新建立。</p>
      <button className="primary-action" type="button" onClick={props.onCancel}>關閉</button>
    </section>;
  }
  return <ExecutionTripPaperDetail {...props} legRecord={legs[0]} />;
}
function parseActualTimeRange(value) {
  const normalized = normalizeClockRangeInput(value);
  return normalized ? normalized.split('–') : ['', ''];
}
function ExecutionTripPaperDetail({ execution, legRecord, vehicles, persons, dispatchCandidates, canAddCarpool, onSaved, canComplete, canVoid, onCancel, onVoid, onReopen }) {
  const getOvertimeLegValues = (record) => {
    const overtime = record.overtimeRecord;
    const dispatches = record.dispatches || [];
    return {
      ...record,
      overtimeHours: overtime?.hours ?? record.overtimeHours ?? '',
      overtimeTime: overtime
        ? `${formatClock(overtime.startTime)}–${formatClock(overtime.endTime)}`
        : record.overtimeTime || '',
      overtimeType: overtime?.overtimeType || record.overtimeType || '平日加班',
      overtimeReason: overtime?.reason || record.overtimeReason || '',
      overtimeDispatchId: overtime?.dispatchId
        ? String(overtime.dispatchId)
        : record.overtimeDispatchId || (dispatches.length === 1 ? String(dispatches[0].id || dispatches[0].dispatchId) : ''),
    };
  };
  const [leg, setLeg] = useState(() => ({
    ...getOvertimeLegValues(legRecord),
    dispatches: getDispatchesWithAutomaticFees((legRecord.dispatches || []).map((dispatch) => ({
      ...dispatch,
      transportFee: dispatch.transportFeeManual ? dispatch.transportFee ?? '' : '',
    })), getOvertimeLegValues(legRecord), dispatchCandidates || [], vehicles),
  }));
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [isEditing, setIsEditing] = useState(execution.status !== 'completed');
  const [selectedDispatch, setSelectedDispatch] = useState(null);
  const [selectedCarpoolDispatchId, setSelectedCarpoolDispatchId] = useState('');
  const [selectedCarpoolExecutionSlotNo, setSelectedCarpoolExecutionSlotNo] = useState('');
  const [addingCarpool, setAddingCarpool] = useState(false);
  const [carpoolError, setCarpoolError] = useState('');
  const [carpoolMessage, setCarpoolMessage] = useState('');
  const preserveDraftOnNextUpdate = useRef(false);
  const linkedDispatches = leg.dispatches || [];
  const dailyItineraryType = linkedDispatches.flatMap((dispatch) => dispatch.requests || [])
    .map((request) => request.dailyItineraryType || request.daily_itinerary_type)
    .find(Boolean);
  const isDailyItinerary = Boolean(dailyItineraryType);
  const isNoCarpoolCategory = linkedDispatches.some((dispatch) => (dispatch.requests || []).some((request) =>
    ['official_business', 'daycare'].includes(request.requestCategory || request.request_category)));
  const hideCarpoolAndFee = isDailyItinerary || isNoCarpoolCategory;
  const executionDate = getTaipeiDocumentDateTime(leg.scheduledStartTime).date;
  const linkedDispatchIds = new Set(linkedDispatches.map((dispatch) => Number(dispatch.id || dispatch.dispatchId)));
  const carpoolCandidates = hideCarpoolAndFee ? [] : getCarpoolDispatchCandidates(dispatchCandidates || [], {
    executionDate,
    linkedDispatchIds,
  });
  const selectedCarpoolDispatch = carpoolCandidates.find((dispatch) =>
    String(dispatch.dispatchId) === selectedCarpoolDispatchId);
  const displayedTransportFee = (dispatch) => dispatch.transportFeeManual
    ? dispatch.transportFee ?? ''
    : getAutomaticDispatchTransportFee(dispatch, leg, linkedDispatches, dispatchCandidates || [], vehicles) ?? '';
  useEffect(() => {
    if (preserveDraftOnNextUpdate.current) {
      preserveDraftOnNextUpdate.current = false;
      setLeg((current) => ({
        ...current,
        dispatches: getDispatchesWithAutomaticFees((legRecord.dispatches || []).map((dispatch) => {
          const currentDispatch = current.dispatches.find((item) =>
            Number(item.id || item.dispatchId) === Number(dispatch.id || dispatch.dispatchId));
          return {
            ...dispatch,
            transportFee: currentDispatch?.transportFee
              ?? (dispatch.transportFeeManual ? dispatch.transportFee ?? '' : ''),
            transportFeeManual: currentDispatch?.transportFeeManual ?? dispatch.transportFeeManual,
            fuelLiters: currentDispatch?.fuelLiters ?? dispatch.fuelLiters ?? '',
          };
        }), { ...current, dispatches: legRecord.dispatches || [] }, dispatchCandidates || [], vehicles),
      }));
      return;
    }
    const updatedLeg = getOvertimeLegValues({
      ...legRecord,
      dispatches: (legRecord.dispatches || []).map((dispatch) => ({
        ...dispatch,
        transportFee: dispatch.transportFeeManual ? dispatch.transportFee ?? '' : '',
      })),
    });
    updatedLeg.dispatches = getDispatchesWithAutomaticFees(updatedLeg.dispatches, updatedLeg, dispatchCandidates || [], vehicles);
    setLeg(updatedLeg);
    setIsEditing(execution.status !== 'completed');
  }, [execution, legRecord]);
  useEffect(() => {
    const closeOnEscape = (event) => { if (event.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onCancel]);
  const updateLeg = (key, value) => setLeg((current) => ({ ...current, [key]: value }));
  const updateDispatch = (dispatchId, key, value) => setLeg((current) => ({
    ...current,
    dispatches: current.dispatches.map((dispatch) => Number(dispatch.id || dispatch.dispatchId) === Number(dispatchId)
      ? { ...dispatch, [key]: value, ...(key === 'transportFee' ? { transportFeeManual: true } : {}) }
      : dispatch),
  }));
  const updateFuel = (dispatchId, value) => setLeg((current) => ({
    ...current,
    dispatches: current.dispatches.map((dispatch) => ({
      ...dispatch,
      fuelLiters: Number(dispatch.id || dispatch.dispatchId) === Number(dispatchId) ? value : '',
    })),
  }));
  async function addCarpoolDispatch() {
    const executionSlotNo = Number(selectedCarpoolExecutionSlotNo);
    if (!selectedCarpoolDispatch || !selectedCarpoolDispatch.availableExecutionSlots.includes(executionSlotNo)) {
      setCarpoolError('請選擇同日派車單及要關聯的執行單號。');
      return;
    }
    setCarpoolError('');
    setCarpoolMessage('');
    setAddingCarpool(true);
    try {
      const response = await fetch(`/api/executions/${execution.id}/dispatches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dispatchId: Number(selectedCarpoolDispatch.dispatchId),
          executionSlotNo,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '加入共乘派車單失敗，請稍後再試。');
      setCarpoolMessage(`已加入 ${selectedCarpoolDispatch.requestNo} 的執行單號 ${executionSlotNo}，共乘住民已帶入。`);
      setSelectedCarpoolDispatchId('');
      setSelectedCarpoolExecutionSlotNo('');
      preserveDraftOnNextUpdate.current = true;
      await onSaved(result, 'associate');
    } catch (failure) {
      setCarpoolError(failure instanceof TypeError
        ? '目前無法連線至派車系統，請稍後再試。'
        : failure.message || '加入共乘派車單失敗，請稍後再試。');
    } finally {
      setAddingCarpool(false);
    }
  }
  async function submit(event) {
    event.preventDefault();
    const action = event.nativeEvent.submitter?.value || 'draft';
    setError('');
    setMessage('');
    setSaving(true);
    try {
      const [actualStartTime, actualEndTime] = parseActualTimeRange(leg.actualTime);
      if (action === 'complete' && isDailyItinerary
        && (!actualStartTime || !actualEndTime || leg.startMileage === '' || leg.startMileage == null
          || leg.endMileage === '' || leg.endMileage == null)) {
        throw new Error('日照固定行程請填妥有效的實際開始與結束時間，以及出車與還車里程。');
      }
      if (action === 'complete' && !isDailyItinerary
        && (leg.startMileage === '' || leg.startMileage == null || leg.endMileage === '' || leg.endMileage == null)) {
        throw new Error('請填寫出車與還車里程。');
      }
      const dispatchRecords = (leg.dispatches || []).map((dispatch, index) => ({
        dispatchId: Number(dispatch.id || dispatch.dispatchId),
        transportFee: displayedTransportFee(dispatch),
        transportFeeManual: Boolean(dispatch.transportFeeManual),
        fuelLiters: index === 0 ? (leg.fuelLiters ?? '') : '',
      }));
      const response = await fetch(`/api/executions/${execution.id}/paper-record`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          legs: [{
            ...leg,
            dispatchRecords,
            transportFee: '',
            vehicleId: Number(leg.vehicleId),
            driverPersonId: leg.driverPersonId ? Number(leg.driverPersonId) : '',
            overtimeType: leg.overtimeType,
            overtimeReason: leg.overtimeReason,
            overtimeDispatchId: leg.overtimeDispatchId,
          }],
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '儲存執行單失敗，請稍後再試。');
      setMessage(action === 'complete' ? '執行單已完成結案' : '紙本資料已儲存');
      await onSaved(result, action);
      if (action === 'complete') setIsEditing(false);
    } catch (failure) {
      setError(failure instanceof TypeError
        ? '目前無法連線至派車系統，請確認網路後再重試。'
        : failure.message || '儲存執行單失敗，請稍後再試。');
    } finally {
      setSaving(false);
    }
  }
  return <><div className="edit-dialog-backdrop execution-detail-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
    <section className="edit-dialog execution-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="execution-detail-title">
      <div className="panel-heading"><div><p className="panel-kicker">EXECUTION DETAILS</p><h2 id="execution-detail-title">執行單 {execution.executionNo} <StatusBadge status={execution.status} /></h2><p>本筆執行單記錄一趟完整出車，可關聯同趟共乘派車單。</p></div><button className="icon-button" type="button" aria-label="關閉執行單完整內容" onClick={onCancel}><X size={18} /></button></div>
      <div className="execution-detail-dispatches"><strong>本趟關聯派車單</strong><div className="execution-dispatch-links">{linkedDispatches.map((dispatch) => <button className="trip-action-button execution-dispatch-button" type="button" key={dispatch.id || dispatch.dispatchId} onClick={() => setSelectedDispatch(dispatch)}>{dispatch.requestNo || `派車單 #${dispatch.id || dispatch.dispatchId}`}</button>)}</div></div>
      {execution.notes && <p className="form-notice execution-notes"><strong>執行單備註</strong>{execution.notes}</p>}
      {isEditing && <p className="mileage-context">{isDailyItinerary ? '日照固定行程請回填實際開始時間、實際結束時間、出車里程、還車里程與加油數（公升）；不需輸入交通費或列印派車單。' : '每筆執行單只需填寫該車的出車與還車里程，系統會自動計算本筆里程。共乘派車單不需重複輸入里程，報表會將同一趟里程只計一次。'}</p>}
      {isEditing && !isDailyItinerary && !hideCarpoolAndFee && <p className="mileage-context">交通費依實際車種、目的地、執行單趟次與共乘狀況自動試算，可人工調整；手動修正後會保留。</p>}
      <form className="execution-paper-form" onSubmit={submit}>
        <section className="execution-leg-sheet">
          <h3>本趟執行資料</h3>
          <div className="execution-info-grid">
            <div className="execution-info-field"><span>執行單號</span><strong>{execution.executionNo}</strong></div>
            <label className="execution-info-field"><span>駕駛</span>{isEditing ? <select className="form-select" value={leg.driverPersonId || ''} onChange={(event) => updateLeg('driverPersonId', event.target.value)}><option value="">沿用派車單指派駕駛</option>{persons.filter((person) => person.status === 'active' || Number(person.id) === Number(leg.driverPersonId)).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select> : <strong>{leg.driverName || '—'}</strong>}</label>
            <label className="execution-info-field"><span>車號</span>{isEditing && !isDailyItinerary ? <select className="form-select" value={leg.vehicleId || ''} onChange={(event) => {
              const selectedVehicle = vehicles.find((vehicle) => Number(vehicle.id) === Number(event.target.value));
              setLeg((current) => {
                const updatedLeg = { ...current, vehicleId: event.target.value, vehicleType: selectedVehicle?.vehicle_type || '' };
                return { ...updatedLeg, dispatches: getDispatchesWithAutomaticFees(current.dispatches, updatedLeg, dispatchCandidates || [], vehicles) };
              });
            }} required><option value="">選擇車號</option>{vehicles.filter((vehicle) => vehicle.status === 'available' || Number(vehicle.id) === Number(leg.vehicleId)).map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate_no}</option>)}</select> : <strong>{leg.plateNo || '—'}</strong>}</label>
            <label className="execution-info-field"><span>實際起訖時間</span>{isEditing ? <TimeRangeInput value={leg.actualTime || ''} required={isDailyItinerary} onChange={(actualTime) => updateLeg('actualTime', actualTime)} /> : <strong>{normalizeClockRangeInput(leg.actualTime) || leg.actualTime || '—'}</strong>}</label>
            <label className="execution-info-field"><span>出車里程（公里）</span>{isEditing ? <input className="form-control" type="number" min={0} step={1} value={leg.startMileage ?? ''} onChange={(event) => updateLeg('startMileage', event.target.value)} /> : <strong>{leg.startMileage == null ? '—' : leg.startMileage}</strong>}</label>
            <label className="execution-info-field"><span>還車里程（公里）</span>{isEditing ? <input className="form-control" type="number" min={0} step={1} value={leg.endMileage ?? ''} onChange={(event) => updateLeg('endMileage', event.target.value)} /> : <strong>{leg.endMileage == null ? '—' : leg.endMileage}</strong>}</label>
            <label className="execution-info-field"><span>加油數（公升）</span>{isEditing ? <input className="form-control" type="number" min={0} step="0.01" value={leg.fuelLiters ?? ''} onChange={(event) => updateLeg('fuelLiters', event.target.value)} /> : <strong>{leg.fuelLiters == null ? '—' : `${Number(leg.fuelLiters).toFixed(2)} 公升`}</strong>}</label>
            <div className="execution-info-field"><span>本筆執行單里程數（自動計算）</span><strong>{leg.startMileage !== '' && leg.startMileage != null && leg.endMileage !== '' && leg.endMileage != null
              ? `${Number(leg.endMileage) - Number(leg.startMileage)} 公里`
              : '填寫出車、還車里程後自動計算'}</strong></div>
            {!isDailyItinerary && <>
              <label className="execution-info-field"><span>加班時數</span>{isEditing && leg.overtimeRecord?.status !== 'approved' ? <input className="form-control" type="number" min={0.1} max={24} step="0.1" value={leg.overtimeHours ?? ''} onChange={(event) => updateLeg('overtimeHours', event.target.value)} /> : <strong>{leg.overtimeHours === '' || leg.overtimeHours == null ? '—' : `${leg.overtimeHours} 小時`}</strong>}</label>
              <label className="execution-info-field"><span>加班起訖時間</span>{isEditing && leg.overtimeRecord?.status !== 'approved' ? <TimeRangeInput value={leg.overtimeTime || ''} onChange={(overtimeTime) => updateLeg('overtimeTime', overtimeTime)} /> : <strong>{normalizeClockRangeInput(leg.overtimeTime) || leg.overtimeTime || '—'}</strong>}</label>
              <label className="execution-info-field"><span>加班類別</span>{isEditing && leg.overtimeRecord?.status !== 'approved' ? <select className="form-select" value={leg.overtimeType || '平日加班'} onChange={(event) => updateLeg('overtimeType', event.target.value)}><option value="平日加班">平日加班</option><option value="假日加班">假日加班</option></select> : <strong>{leg.overtimeRecord?.overtimeType || leg.overtimeType || '—'}</strong>}</label>
              <label className="execution-info-field"><span>加班所屬派車單</span>{isEditing && leg.overtimeRecord?.status !== 'approved' ? <select className="form-select" value={leg.overtimeDispatchId || ''} onChange={(event) => updateLeg('overtimeDispatchId', event.target.value)}><option value="">選擇加班所屬派車單</option>{linkedDispatches.map((dispatch) => <option key={dispatch.id || dispatch.dispatchId} value={dispatch.id || dispatch.dispatchId}>{dispatch.requestNo || `派車單 #${dispatch.id || dispatch.dispatchId}`}</option>)}</select> : <strong>{linkedDispatches.find((dispatch) => Number(dispatch.id || dispatch.dispatchId) === Number(leg.overtimeRecord?.dispatchId || leg.overtimeDispatchId))?.requestNo || '—'}</strong>}</label>
              <label className="execution-info-field"><span>加班事由</span>{isEditing && leg.overtimeRecord?.status !== 'approved' ? <input className="form-control" maxLength="500" value={leg.overtimeReason || ''} onChange={(event) => updateLeg('overtimeReason', event.target.value)} /> : <strong>{leg.overtimeRecord?.reason || leg.overtimeReason || '—'}</strong>}</label>
              {leg.overtimeRecord?.status && <div className="execution-info-field"><span>加班審核狀態</span><strong>{driverRecordStatusLabels[leg.overtimeRecord.status] || leg.overtimeRecord.status}</strong></div>}
            </>}
          </div>
          {leg.startMileage != null && leg.endMileage != null && Number(leg.endMileage) < Number(leg.startMileage) && <p className="form-error" role="alert">還車里程不可小於出車里程。</p>}
        </section>
        {canAddCarpool && !hideCarpoolAndFee && ['assigned', 'in_progress'].includes(execution.status) && <div className="execution-carpool-association">
          <label className="form-field">
            <span className="field-label">新增共乘派車單</span>
            <select className="form-select" value={selectedCarpoolDispatchId} disabled={addingCarpool || saving} onChange={(event) => {
              setSelectedCarpoolDispatchId(event.target.value);
              setSelectedCarpoolExecutionSlotNo('');
              setCarpoolError('');
              setCarpoolMessage('');
            }}>
              <option value="">選擇同日派車單</option>
              {carpoolCandidates.map((candidate) => (
                <option key={candidate.dispatchId} value={String(candidate.dispatchId)}>
                  {getExecutionDispatchLabel(candidate)}
                </option>
              ))}
            </select>
          </label>
          {selectedCarpoolDispatch && <div className="execution-carpool-preview">
            <strong>{selectedCarpoolDispatch.requestNo}</strong>
            <label className="form-field">
              <span className="field-label">關聯此派車單的執行單號</span>
              <select className="form-select" value={selectedCarpoolExecutionSlotNo} required disabled={addingCarpool || saving} onChange={(event) => {
                setSelectedCarpoolExecutionSlotNo(event.target.value);
                setCarpoolError('');
              }}>
                <option value="">選擇執行單號</option>
                {selectedCarpoolDispatch.availableExecutionSlots.map((slotNo) => (
                  <option key={slotNo} value={String(slotNo)}>執行單號 {slotNo}</option>
                ))}
              </select>
            </label>
            <span>選擇此派車單實際搭乘的趟次，並關聯到目前這筆共乘執行資料。</span>
            <span>共乘住民：{selectedCarpoolDispatch.residentNames.join('、') || '未提供'}</span>
            <span>{[
              selectedCarpoolDispatch.subject && selectedCarpoolDispatch.subject !== selectedCarpoolDispatch.residentNames.join('、')
                ? selectedCarpoolDispatch.subject : '',
              selectedCarpoolDispatch.destination || '未提供目的地',
            ].filter(Boolean).join(' · ')}</span>
            {(Number(selectedCarpoolDispatch.vehicleId) !== Number(leg.vehicleId)
              || Number(selectedCarpoolDispatch.driverId) !== Number(leg.driverPersonId)) && <span>此派車單原安排的車輛或駕駛不同，請確認本趟實際資料。</span>}
            <button className="primary-action" type="button" disabled={addingCarpool || saving || !selectedCarpoolExecutionSlotNo} onClick={addCarpoolDispatch}>
              {addingCarpool ? '加入中…' : '關聯至本趟'}
            </button>
          </div>}
          {carpoolCandidates.length === 0 && <p className="mileage-context">目前沒有可加入的同日派車單。</p>}
          {carpoolError && <div className="form-error" role="alert"><CircleAlert size={16} />{carpoolError}</div>}
          {carpoolMessage && <div className="success-bar" role="status"><Check size={16} />{carpoolMessage}</div>}
        </div>}
        <section className="execution-leg-sheet">
          <h3>{isDailyItinerary ? '日照固定派車單' : '派車單、共乘與費用'}</h3>
          <div className="execution-dispatch-records">
            {linkedDispatches.map((dispatch) => {
              const dispatchId = Number(dispatch.id || dispatch.dispatchId);
              const passengers = getSharedResidentNames(leg, dispatchId);
              return <article className="execution-dispatch-card" key={dispatchId}>
                <header className="execution-dispatch-card-heading">
                  <div><button className="execution-dispatch-order-link" type="button" onClick={() => setSelectedDispatch(dispatch)}>{dispatch.requestNo || `派車單 #${dispatchId}`}</button><span>{isDailyItinerary ? `${dailyItineraryLabels[dailyItineraryType]}・市區` : [`執行單號 ${dispatch.executionSlotNo ?? '—'}`, dispatch.requests?.map((request) => request.businessReason || request.business_reason || request.purpose).filter(Boolean).join('、') || '派車資料'].join(' · ')}</span></div>
                  <StatusBadge status={dispatch.dispatchStatus || dispatch.tripStatus} />
                </header>
                <div className="execution-dispatch-fields">
                  {!hideCarpoolAndFee && <div className="execution-dispatch-field"><span>共乘住民</span><strong>{passengers || '—'}</strong></div>}
                  {!hideCarpoolAndFee && <label className="execution-dispatch-field"><span>紙本交通費（元）</span>{isEditing ? <input className="form-control" type="number" min={0} step="0.01" value={dispatch.transportFee ?? ''} aria-label={`${dispatch.requestNo || '派車單'}紙本交通費`} onChange={(event) => updateDispatch(dispatchId, 'transportFee', event.target.value)} /> : <strong>{dispatch.transportFee == null ? '—' : Number(dispatch.transportFee).toLocaleString('zh-TW')}</strong>}</label>}
                </div>
              </article>;
            })}
            {!linkedDispatches.length && <p className="mileage-context">此執行單尚未關聯派車單。</p>}
          </div>
        </section>
        {error && <div className="form-error" role="alert"><CircleAlert size={16} />{error}</div>}
        {message && <div className="success-bar" role="status"><Check size={16} />{message}</div>}
        <div className="execution-detail-actions">
          {execution.status === 'completed' && !isEditing && <button className="trip-action-button" type="button" onClick={async () => {
            setMessage('');
            try {
              await onReopen();
              setIsEditing(true);
            } catch (failure) {
              setMessage(failure.message || '重開執行單失敗');
            }
          }}><Pencil size={15} />編輯</button>}
          {isEditing && <button className="trip-action-button" type="submit" value="draft" disabled={saving || addingCarpool}><Check size={15} />{saving ? '儲存中…' : '儲存'}</button>}
          {isEditing && canComplete && <button className="primary-action complete-execution-action" type="submit" value="complete" disabled={saving || addingCarpool}>{saving ? '儲存中…' : '儲存並完成執行單'}</button>}
          <button className="trip-action-button" type="button" onClick={onCancel}>關閉</button>
          {canVoid && <button className="trip-action-button return-action" type="button" onClick={onVoid}>取消執行單</button>}
        </div>
      </form>
    </section>
  </div>{selectedDispatch && <ExecutionDispatchDetailDialog dispatch={selectedDispatch} onClose={() => setSelectedDispatch(null)} />}</>;
}
function ExecutionDispatchDetailDialog({ dispatch, onClose }) {
  const requests = dispatch.requests || [];
  const overtimeRecords = dispatch.overtimeRecords || [];
  const requestValues = (request) => {
    const get = (camel, snake = camel) => request[camel] ?? request[snake];
    const category = getRequestCategoryLabel(request) || '—';
    const businessReason = getRequestBusinessReason(request);
    const payment = ({ public: '公費', private: '自費' })[get('paymentType', 'payment_type')] || '—';
    return [
      ['申請人／單位', [get('requesterName', 'requester_name'), get('unitName', 'unit_name')].filter(Boolean).join('／')],
      ['預計用車時間', formatTaipeiInterval(get('startTime', 'start_time'), get('endTime', 'end_time'))],
      ['類別／事由', [category, businessReason].filter(Boolean).join('／')],
      ['申請狀態／用途', [statusLabels[get('status')] || get('status'), get('bookingType', 'booking_type')].filter(Boolean).join('／')],
      ['住民／案號', [get('residentName', 'resident_name'), get('caseNo', 'case_no')].filter(Boolean).join('／')],
      ['醫療院所', get('medicalInstitutionName', 'medical_institution_name')],
      ['目的地異動原因', request.destinationChangeReason || dispatch.destinationChangeReason],
      ['身分／傳染病', `${payment}／${get('hasInfectiousDisease', 'has_infectious_disease') ? '是' : '否'}`],
      ['自駕駕駛', get('selfDriveDriverName', 'self_drive_driver_name')],
      ['需求車種', get('requestedVehicleType', 'requested_vehicle_type')],
      ['補正原因', get('correctionReason', 'correction_reason')],
      ['備註', request.notes],
    ];
  };
  return <div className="edit-dialog-backdrop execution-dispatch-detail-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="edit-dialog execution-dispatch-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="execution-dispatch-detail-title">
      <div className="panel-heading"><div><p className="panel-kicker">DISPATCH ORDER</p><h2 id="execution-dispatch-detail-title">{dispatch.requestNo || `派車單 #${dispatch.id || dispatch.dispatchId}`}</h2></div><button className="icon-button" type="button" aria-label="關閉派車單完整內容" onClick={onClose}><X size={18} /></button></div>
      <dl className="request-detail-grid">
        <div className="request-detail-field"><dt>派車車輛／駕駛</dt><dd>{[dispatch.plateNo, dispatch.driverName].filter(Boolean).join('／') || '—'}</dd></div>
        <div className="request-detail-field"><dt>派車預定時間</dt><dd>{formatTaipeiInterval(dispatch.scheduledStartTime, dispatch.scheduledEndTime)}</dd></div>
        <div className="request-detail-field"><dt>派車狀態／備註</dt><dd>{[statusLabels[dispatch.dispatchStatus] || dispatch.dispatchStatus, dispatch.notes].filter(Boolean).join('／') || '—'}</dd></div>
        <div className="request-detail-field"><dt>加班紀錄／關聯執行單</dt><dd>{overtimeRecords.length ? overtimeRecords.map((record) => `${record.executionNo || '—'} · ${record.driverName || '—'} · ${record.hours} 小時 · ${record.startTime}–${record.endTime} · ${driverRecordStatusLabels[record.status] || record.status}`).join('；') : '—'}</dd></div>
        {requests.flatMap((request, index) => requestValues(request).map(([label, value]) => <div className="request-detail-field" key={`${request.id || index}-${label}`}><dt>{requests.length > 1 ? `${request.requestNo || `申請 ${index + 1}`} · ${label}` : label}</dt><dd>{value || '—'}</dd></div>))}
      </dl>
      <div className="edit-dialog-footer"><span /><button className="primary-action" type="button" onClick={onClose}>關閉</button></div>
    </section>
  </div>;
}
function TripPaperTable({ execution, leg }) {
  const linked = leg.dispatches || [];
  const requests = linked.flatMap((item) => item.requests || []);
  const requestNumbers = [...new Set(linked.flatMap((item) => item.requestNumbers || [item.requestNo]).filter(Boolean))];
  const categories = [...new Set(requests.map(getRequestCategoryLabel).filter(Boolean))];
  const distance = leg.startMileage != null && leg.endMileage != null ? Number(leg.endMileage) - Number(leg.startMileage) : null;
  const mileageText = `${leg.startMileage == null ? '\u2014' : Number(leg.startMileage).toLocaleString('zh-TW')} / ${leg.endMileage == null ? '\u2014' : Number(leg.endMileage).toLocaleString('zh-TW')} km`;
  const scheduledTimes = [getTaipeiDocumentDateTime(leg.scheduledStartTime).time, getTaipeiDocumentDateTime(leg.scheduledEndTime).time];
  const paperExecutionTime = leg.actualTime || (leg.scheduledStartTime ? scheduledTimes.join('\u2013') : '\u2014');
  const dispatchFees = linked.map((dispatch) => `${dispatch.requestNo || `派車單 #${dispatch.id}`}: ${dispatch.transportFee == null ? '\u2014' : Number(dispatch.transportFee).toLocaleString('zh-TW')}`).join(' / ');
  return <div className="trip-paper-table-wrap"><table className="trip-paper-table"><tbody>
    <tr><th>{'\u57f7\u884c\u55ae\u865f'}</th><td>{execution.executionNo || '\u2014'}</td></tr>
    {linked.length > 1 && <tr><th>{'\u5171\u4e58\u6d3e\u8eca\u55ae'}</th><td>{requestNumbers.join(' / ')}</td></tr>}
    <tr><th>{'\u6d3e\u8eca\u55ae'}</th><td>{requestNumbers.join(' / ') || '\u2014'}</td></tr>
    <tr><th>{'\u7533\u8acb\u4eba\uff0f\u55ae\u4f4d'}</th><td>{requests.length ? requests.map((request) => <div className="trip-record-request-detail" key={request.id}>{request.requesterName || '\u2014'} / {request.unitName || '\u2014'}</div>) : '\u2014'}</td></tr>
    <tr><th>{'\u985e\u5225'}</th><td>{categories.join(' / ') || '\u2014'}</td></tr>
    <tr><th>{'\u4f4f\u6c11\u6848\u865f'}</th><td>{requests.map((request) => request.caseNo).filter(Boolean).join(' / ') || '\u2014'}</td></tr>
    <tr><th>{'\u9810\u7d04\u6642\u6bb5\uff0f\u8cbb\u7528'}</th><td>{requests.length ? requests.map((request) => <div className="trip-record-request-detail" key={request.id}>{formatTaipeiInterval(request.startTime, request.endTime)} / {request.paymentType === 'public' ? '\u516c\u8cbb' : request.paymentType === 'private' ? '\u81ea\u8cbb' : '\u2014'}</div>) : '\u2014'}</td></tr>
    <tr><th>{'\u4f4f\u6c11\uff0f\u91ab\u7642\u9662\u6240'}</th><td>{requests.length ? requests.map((request) => <div className="trip-record-request-detail" key={request.id}>{request.residentName || '\u2014'} / {request.medicalInstitutionName || '\u2014'}</div>) : '\u2014'}</td></tr>
    <tr><th>{'\u81ea\u99d5\u99d5\u99db\uff0f\u50b3\u67d3\u75c5'}</th><td>{requests.length ? requests.map((request) => <div className="trip-record-request-detail" key={request.id}>{request.selfDriveDriverName || '\u2014'} / {request.hasInfectiousDisease ? '\u662f' : '\u5426'}</div>) : '\u2014'}</td></tr>
    <tr><th>{'\u7533\u8acb\u5099\u8a3b'}</th><td>{requests.map((request) => request.notes).filter(Boolean).join(' / ') || '\u2014'}</td></tr>
    <tr><th>{'\u8eca\u8f1b\uff0f\u99d5\u99db'}</th><td>{leg.plateNo || '\u2014'} / {leg.driverName || '\u2014'}</td></tr>
    <tr><th>{'\u9810\u5b9a\u7528\u8eca\u6642\u9593'}</th><td>{formatTaipeiInterval(leg.scheduledStartTime, leg.scheduledEndTime)}</td></tr>
    <tr><th>{'\u5730\u9ede'}</th><td><DispatchLocationDisplay dispatches={linked} /></td></tr>
    <tr><th>{'\u5be6\u969b\u57f7\u884c\u6642\u9593'}</th><td>{paperExecutionTime}</td></tr>
    <tr><th>{'\u51fa\u8eca\uff0f\u9084\u8eca\u91cc\u7a0b'}</th><td>{mileageText}</td></tr>
    <tr><th>{'\u884c\u99db\u91cc\u7a0b'}</th><td>{distance == null ? '\u2014' : `${distance.toLocaleString('zh-TW')} km`}</td></tr>
    <tr><th>{'\u52a0\u6cb9\u516c\u5347'}</th><td>{leg.fuelLiters == null ? '\u2014' : `${leg.fuelLiters} L`}</td></tr>
    <tr><th>{'\u4ea4\u901a\u8cbb'}</th><td>{dispatchFees || (leg.transportFee == null ? '\u2014' : `${Number(leg.transportFee).toLocaleString('zh-TW')}`)}</td></tr>
    <tr><th>{'\u99d5\u99db\u52a0\u73ed\u6642\u6578\uff0f\u6642\u9593'}</th><td>{leg.overtimeHours == null ? '\u2014' : `${leg.overtimeHours} \u5c0f\u6642`} / {leg.overtimeTime || '\u2014'}</td></tr>
    {leg.vehicleType === '\u5fa9\u5eb7\u5df4\u58eb' && <tr><th>{'\u5171\u4e58\u4eba'}</th><td>{getSharedResidentNames(leg) || '\u2014'}</td></tr>}
    <tr><th>{'\u57f7\u884c\u55ae\u5099\u8a3b'}</th><td>{execution.notes || '\u2014'}</td></tr>
  </tbody></table></div>;
}
function TripRecordDialog({ execution, leg, onClose }) {
  useEffect(() => {
    const closeOnEscape = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);
  return <div className="edit-dialog-backdrop trip-record-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="edit-dialog trip-record-dialog" role="dialog" aria-modal="true" aria-labelledby="trip-record-dialog-title">
      <div className="panel-heading"><div><p className="panel-kicker">COMPLETED TRIP</p><h2 id="trip-record-dialog-title">{execution.executionNo}</h2></div><button className="icon-button" type="button" title="\u95dc\u9589" aria-label="\u95dc\u9589\u5b8c\u6574\u5167\u5bb9" onClick={onClose}><X size={16} /></button></div>
      <TripPaperTable execution={execution} leg={leg} />
    </section>
  </div>;
}
function formatDate(value, options = {}) {
  if (!value) return '未設定';
  const date = parseTaipeiInstant(value);
  if (Number.isNaN(date.getTime())) return '未設定';
  const parts = getTaipeiDocumentDateTime(date);
  return `${formatRocDate(parts.date)}${options.hour ? ` ${parts.time}` : ''}`;
}
function formatTaipeiInterval(startValue, endValue) {
  const start = getTaipeiDocumentDateTime(startValue);
  const end = getTaipeiDocumentDateTime(endValue);
  const shortDate = (value) => {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return match ? `${Number(match[1]) - 1911}/${Number(match[2])}/${Number(match[3])}` : '日期未設定';
  };
  if (!start.date) return '\u2014';
  if (!end.date || !end.time) return `${shortDate(start.date)} ${start.time}`.trim();
  const startLabel = `${shortDate(start.date)} ${start.time}`.trim();
  const endLabel = start.date === end.date ? end.time : `${shortDate(end.date)} ${end.time}`;
  return `${startLabel}\u2013${endLabel}`;
}
function getPageSlice(items, requestedPage, pageSize = 8) {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(Math.max(1, requestedPage), pageCount);
  return { page, pageCount, items: items.slice((page - 1) * pageSize, page * pageSize) };
}
function Pagination({ page, pageCount, onChange, total }) {
  if (pageCount <= 1) return null;
  const visiblePages = pageCount <= 7
    ? Array.from({ length: pageCount }, (_, index) => index + 1)
    : [...new Set([1, page - 1, page, page + 1, pageCount].filter((number) => number >= 1 && number <= pageCount))];
  return <nav className="pagination-bar" aria-label="清單分頁">
    <span>共 {total} 筆 · 第 {page} / {pageCount} 頁</span>
    <div><button type="button" className="trip-action-button" onClick={() => onChange(1)} disabled={page <= 1}>第一頁</button>
      <button type="button" className="trip-action-button" onClick={() => onChange(page - 1)} disabled={page <= 1}>上一頁</button>
      {visiblePages.map((number, index) => <Fragment key={number}>{index > 0 && number - visiblePages[index - 1] > 1 && <span aria-hidden="true">…</span>}<button type="button" className={`pagination-number ${number === page ? 'selected' : ''}`} aria-current={number === page ? 'page' : undefined} onClick={() => onChange(number)}>{number}</button></Fragment>)}
      <button type="button" className="trip-action-button" onClick={() => onChange(page + 1)} disabled={page >= pageCount}>下一頁</button>
      <button type="button" className="trip-action-button" onClick={() => onChange(pageCount)} disabled={page >= pageCount}>最後頁</button></div>
  </nav>;
}
function toDateTimeInput(value) {
  if (!value) return '';
  const parts = getTaipeiDocumentDateTime(value);
  return parts.date && parts.time ? `${parts.date}T${parts.time}` : '';
}
function formatAuditDetails(audit, vehicles = [], persons = []) {
  try {
    const details = JSON.parse(audit.details);
    const vehicleName = (id) => vehicles.find((item) => Number(item.id) === Number(id))?.plate_no || (id ? `車輛 ${id}` : '未指定');
    const driverName = (id) => persons.find((item) => Number(item.id) === Number(id))?.name || (id ? `駕駛 ${id}` : '未指定');
    if (audit.action === 'assign' && details.vehicleId != null) {
      return `安排車輛：${vehicleName(details.vehicleId)}；駕駛：${driverName(details.driverPersonId)}；預計用車時間：${details.scheduledStartTime || '未指定'} 至 ${details.scheduledEndTime || '未指定'}`;
    }
    if (audit.action === 'cancel') {
      return `取消原因：${details.reason || '未提供'}；原安排：${details.vehicle || '未指定車輛'} / ${details.driver || '未指定駕駛'}`;
    }
    if (audit.action === 'reassign' || audit.action === 'assign') {
      const from = details.from || {};
      const to = details.to || {};
      return `車輛 ${from.vehicle || '—'} → ${to.vehicle || '—'}；駕駛 ${from.driver || '—'} → ${to.driver || '—'}`;
    }
    if (audit.action === 'date_change') return `用車日期 ${details.fromDate || '—'} → ${details.toDate || '—'}`;
    if (audit.action === 'destination_change') return `目的地 ${details.from || '—'} → ${details.to || '—'}${details.plannedDestination ? `；原預定地點：${details.plannedDestination}` : ''}`;
    return typeof details === 'string' ? details : Object.entries(details).map(([key, value]) => `${key}：${value}`).join('；');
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
function Metric({ label, value, note, icon: Icon, tone, trend, onClick, expanded, children }) {
  const Tag = 'article';
  return (
    <Tag className={`metric-panel${onClick ? ' metric-panel-button' : ''}`} onClick={onClick} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={onClick ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onClick(); } } : undefined} aria-expanded={onClick ? expanded : undefined}>
      <div className={`metric-icon ${tone}`}><Icon size={19} strokeWidth={2} /></div>
      <p className="metric-label">{label}</p>
      <div className="metric-value-row">
        <strong className="metric-value">{value}</strong>
        {trend && <span className="metric-trend"><ArrowUpRight size={14} />{trend}</span>}
      </div>
      <p className="metric-note">{note}</p>{children}
    </Tag>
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
function MasterListDialog({ title, search, onSearch, onClose, children }) {
  return <div className="edit-dialog-backdrop master-list-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="edit-dialog master-list-dialog" role="dialog" aria-modal="true" aria-labelledby="master-list-title">
      <div className="panel-heading"><div><p className="panel-kicker">MASTER DATA</p><h2 id="master-list-title">{title}</h2></div><button className="icon-button" type="button" title="返回" aria-label="返回基礎資料" onClick={onClose}><X size={16} /></button></div>
      <label className="search-box master-detail-search"><Search size={16} /><input value={search} onChange={onSearch} placeholder={`搜尋${title}`} /></label>
      <div className="master-detail-list">{children}</div>
    </section>
  </div>;
}
function RequestDetailDialog({ request, onClose }) {
  if (!request) return null;
  const get = (camel, snake = camel) => request[camel] ?? request[snake];
  const category = getRequestCategoryLabel(request) || '—';
  const payment = ({ public: '公費', private: '自費' })[get('paymentType', 'payment_type')] || '—';
  const start = get('startTime', 'start_time');
  const end = get('endTime', 'end_time');
  const destinationChangeReason = get('destinationChangeReason', 'destination_change_reason');
  const values = [
    ['派車單號', get('requestNo', 'request_no')], ['申請人', request.requester_name || request.created_by_name || request.requesterName],
    ['申請單位', request.unit_name || request.unitName], ['預計用車時間', `${formatTaipeiInterval(start, end)}`],
    ['類別', category], ['事由', dailyItineraryLabels[get('dailyItineraryType', 'daily_itinerary_type')] || getRequestBusinessReason(request) || '—'], ['地點', `${request.destination || '—'}${destinationChangeReason ? ` 異動原因：${destinationChangeReason}` : ''}`], ['住民', get('dailyItineraryType', 'daily_itinerary_type') ? '—' : get('residentName', 'resident_name') || '—'],
    ['身分', payment], ['狀態', statusLabels[request.status] || request.status], ['住民案號', get('caseNo', 'case_no')],
    ['自駕駕駛', get('selfDriveDriverName', 'self_drive_driver_name')],
    ['車種', request.assignedVehicleType || get('requestedVehicleType', 'requested_vehicle_type')], ['醫療院所', get('medicalInstitutionName', 'medical_institution_name')],
    ['傳染病', get('hasInfectiousDisease', 'has_infectious_disease') ? '是' : '否'], ['補正／作廢原因', get('correctionReason', 'correction_reason') || request.cancellation_reason], ['備註', request.notes],
  ];
  return <div className="edit-dialog-backdrop request-detail-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="edit-dialog request-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="request-detail-title">
      <div className="panel-heading"><div><p className="panel-kicker">DISPATCH ORDER</p><h2 id="request-detail-title">完整內容</h2></div><button className="icon-button" type="button" aria-label="關閉派車單完整內容" onClick={onClose}><X size={18} /></button></div>
      <dl className="request-detail-grid">{values.map(([label, value]) => <div className="request-detail-field" key={label}><dt>{label}</dt><dd>{value || '—'}</dd></div>)}</dl>
      <div className="edit-dialog-footer"><span /><button className="primary-action" type="button" onClick={onClose}>關閉</button></div>
    </section>
  </div>;
}
function App() {
  const [activePage, setActivePage] = useState('overview');
  const [driverLeaveSection, setDriverLeaveSection] = useState('apply');
  const [driverOvertimeSection, setDriverOvertimeSection] = useState('apply');
  const [driverAttendanceSection, setDriverAttendanceSection] = useState('stats');
  const [selectedReportKey, setSelectedReportKey] = useState('');
  const [selectedReportEntry, setSelectedReportEntry] = useState(null);
  const [masterListDetail, setMasterListDetail] = useState('');
  const [authUser, setAuthUser] = useState(null);
  const [sessionInfo, setSessionInfo] = useState(null);
  const [loginForm, setLoginForm] = useState({ username: '', password: '' });
  const [loginMessage, setLoginMessage] = useState('');
  const [loginPending, setLoginPending] = useState(false);
  const [passwordChangeOpen, setPasswordChangeOpen] = useState(false);
  const [passwordChangeForm, setPasswordChangeForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [passwordChangeMessage, setPasswordChangeMessage] = useState({ error: '', success: '' });
  const [savingPasswordChange, setSavingPasswordChange] = useState(false);
  const [dashboard, setDashboard] = useState(null);
  const [fleetExpanded, setFleetExpanded] = useState(false);
  const [requests, setRequests] = useState([]);
  const [selectedRequestDetail, setSelectedRequestDetail] = useState(null);
  const [printRequest, setPrintRequest] = useState(null);
  const [driverLeaves, setDriverLeaves] = useState([]);
  const [driverOvertime, setDriverOvertime] = useState([]);
  const [overtimeLinkSelections, setOvertimeLinkSelections] = useState({});
  const [driverLeaveForm, setDriverLeaveForm] = useState(emptyDriverLeaveForm);
  const [driverOvertimeForm, setDriverOvertimeForm] = useState(emptyDriverOvertimeForm);
  const [driverAttendance, setDriverAttendance] = useState([]);
  const [attendanceYear, setAttendanceYear] = useState(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', year: 'numeric' }).format(new Date()));
  const [attendanceAllowances, setAttendanceAllowances] = useState({});
  const [attendanceMessage, setAttendanceMessage] = useState({ error: '', success: '' });
  const [savingAllowanceId, setSavingAllowanceId] = useState(null);
  const [dispatches, setDispatches] = useState([]);
  const [executions, setExecutions] = useState([]);
  const [executionFilters, setExecutionFilters] = useState({ date: '', status: '', vehicleId: '', driverId: '', query: '' });
  const [executionDetailId, setExecutionDetailId] = useState(null);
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
  const [dailyItineraryWarning, setDailyItineraryWarning] = useState('');
  const [currentMonthItineraryStatus, setCurrentMonthItineraryStatus] = useState({ error: '', success: '', warning: '' });
  const [dispatchingCurrentMonthItineraries, setDispatchingCurrentMonthItineraries] = useState(false);
  const [search, setSearch] = useState('');
  const [requestFilters, setRequestFilters] = useState({ requestNo: '', unit: '', vehicleId: '', date: '' });
  const [pendingRequestFilters, setPendingRequestFilters] = useState({ requestNo: '', unit: '', date: '' });
  const [listPages, setListPages] = useState({ requests: 1, pending: 1, dispatches: 1, audit: 1, executions: 1, driverLeaves: 1, driverOvertime: 1 });
  useEffect(() => setListPages({ requests: 1, pending: 1, dispatches: 1, audit: 1, executions: 1, driverLeaves: 1, driverOvertime: 1 }), [search]);
  useEffect(() => setListPages((current) => ({ ...current, executions: 1 })), [executionFilters]);
  const [unitForm, setUnitForm] = useState(emptyUnitForm);
  const [personForm, setPersonForm] = useState(emptyPersonForm);
  const [unitMessage, setUnitMessage] = useState({ error: '', success: '' });
  const [personMessage, setPersonMessage] = useState({ error: '', success: '' });
  const [institutionForm, setInstitutionForm] = useState({ name: '' });
  const [institutionMessage, setInstitutionMessage] = useState({ error: '', success: '' });
  const [masterData2Section, setMasterData2Section] = useState('overview');
  const [masterDataSection, setMasterDataSection] = useState('overview');
  const [savingInstitution, setSavingInstitution] = useState(false);
  const [savingUnit, setSavingUnit] = useState(false);
  const [savingPerson, setSavingPerson] = useState(false);
  const [vehicleForm, setVehicleForm] = useState(emptyVehicleForm);
  const [vehicleMessage, setVehicleMessage] = useState({ error: '', success: '' });
  const [savingVehicle, setSavingVehicle] = useState(false);
  const [assigningRequestId, setAssigningRequestId] = useState(null);
  const [dispatchForm, setDispatchForm] = useState(emptyDispatchForm);
  const [executionCreateForm, setExecutionCreateForm] = useState(emptyExecutionCreateForm);
  const [creatingExecutionSlot, setCreatingExecutionSlot] = useState(null);
  const [dispatchError, setDispatchError] = useState('');
  const [dispatchSuccess, setDispatchSuccess] = useState('');
  const [savingDispatch, setSavingDispatch] = useState(false);
  const [dateChangeRequest, setDateChangeRequest] = useState(null);
  const [dateChangeValue, setDateChangeValue] = useState('');
  const [dateChangeError, setDateChangeError] = useState('');
  const [savingDateChange, setSavingDateChange] = useState(false);
  const [tripUpdatingId, setTripUpdatingId] = useState(null);
  const [tripMessage, setTripMessage] = useState({ error: '', success: '' });
  const [reassigningDispatchId, setReassigningDispatchId] = useState(null);
  const [reassignmentForm, setReassignmentForm] = useState(emptyDispatchForm);
  const [reassignmentError, setReassignmentError] = useState('');
  const [reassignmentSuccess, setReassignmentSuccess] = useState('');
  const [editingDestinationId, setEditingDestinationId] = useState(null);
  const [destinationForm, setDestinationForm] = useState({ destination: '', reason: '' });
  const [destinationError, setDestinationError] = useState('');
  const [cancelingDispatchId, setCancelingDispatchId] = useState(null);
  const [calendarDate, setCalendarDate] = useState(() => addCalendarDays(new Date(), 1));
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarFiltersOpen, setCalendarFiltersOpen] = useState(false);
  const [calendarFilters, setCalendarFilters] = useState({ requestNo: '', unit: '', vehicleId: '' });
  const [selectedCalendarDispatch, setSelectedCalendarDispatch] = useState(null);
  const [selectedTripRecord, setSelectedTripRecord] = useState(null);
  const [accountForm, setAccountForm] = useState({ username: '', email: '', password: '', roleIds: [], personId: '', status: 'active' });
  const [resetConfirmation, setResetConfirmation] = useState('');
  const [resetMessage, setResetMessage] = useState({ error: '', success: '' });
  const [resettingData, setResettingData] = useState(false);
  const [accountMessage, setAccountMessage] = useState({ error: '', success: '' });
  const [savingAccount, setSavingAccount] = useState(false);
  const [editingRecord, setEditingRecord] = useState(null);
  const [entityForm, setEntityForm] = useState({});
  const [entityMessage, setEntityMessage] = useState({ error: '', success: '' });
  const [savingEntity, setSavingEntity] = useState(false);
  const [reportFilters, setReportFilters] = useState({
    execution: emptyReportFilter(), traffic: emptyReportFilter(), overtime: emptyReportFilter(), driver: emptyReportFilter(),
  });
  const [reportWorkbookDateRange, setReportWorkbookDateRange] = useState({ startDate: '', endDate: '' });
  useEffect(() => {
    if (!calendarOpen) return undefined;
    const closeOnEscape = (event) => { if (event.key === 'Escape') { setSelectedCalendarDispatch(null); setCalendarOpen(false); } };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [calendarOpen]);
  async function loadData({ quiet = false } = {}) {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const sessionResponse = await fetch('/api/auth/me');
      if (sessionResponse.status === 401) {
        setAuthUser(null);
        setSessionInfo(null);
        setApiOnline(true);
        return;
      }
      if (!sessionResponse.ok) throw new Error(`登入狀態確認失敗（${sessionResponse.status}）`);
      const sessionData = await sessionResponse.json();
      setSessionInfo(sessionData.session);
      const currentUser = sessionData.user;
      const currentRoleCodes = currentUser.roleCodes || (currentUser.roleCode ? [currentUser.roleCode] : []);
      const isAdmin = currentRoleCodes.includes('admin');
      const canManageMasterData = currentRoleCodes.some((role) => ['admin', 'administrative_admin'].includes(role));
      const canOperateFleet = currentRoleCodes.some((role) => ['admin', 'administrative_admin', 'dispatcher'].includes(role));
      setAuthUser(currentUser);
      let itineraryWarning = '';
      if (currentRoleCodes.some((role) => ['admin', 'administrative_admin', 'dispatcher', 'driver'].includes(role))) {
        const month = getTaipeiDocumentDateTime(new Date()).date.slice(0, 7).split('-');
        try {
          const calendarResponse = await fetch(`/api/daily-itineraries?year=${month[0]}&month=${Number(month[1])}`);
          const calendarData = await calendarResponse.json().catch(() => ({}));
          if (!calendarResponse.ok) throw new Error(calendarData.message || '每日固定行程日曆讀取失敗。');
          itineraryWarning = calendarData.calendarWarning
            || (!calendarData.templatesConfigured ? '每日固定行程四組設定尚未完成，或同方向車輛重複，請先完成設定再手動派車。' : '');
        } catch (calendarError) {
          itineraryWarning = calendarError.message || '每日固定行程日曆讀取失敗。';
        }
      }
      setDailyItineraryWarning(itineraryWarning);
      const endpoints = {
        health: fetch('/api/health'),
        requests: fetch('/api/requests'),
        dispatches: fetch('/api/dispatches'),
        units: fetch('/api/units'),
        persons: fetch('/api/persons'),
        vehicles: fetch('/api/vehicles'),
      };
      if (canManageMasterData) endpoints.medicalInstitutions = fetch('/api/medical-institutions');
      if (canOperateFleet) endpoints.dashboard = fetch('/api/reports/dashboard');
      if (canOperateFleet || currentRoleCodes.includes('driver')) endpoints.auditLogs = fetch('/api/audit-logs');
      if (currentRoleCodes.some((role) => ['admin', 'administrative_admin', 'dispatcher', 'driver'].includes(role))) endpoints.executions = fetch('/api/executions');
      if (currentRoleCodes.some((role) => ['admin', 'administrative_admin', 'driver'].includes(role))) {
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
          setSessionInfo(null);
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
      setExecutions(data.executions || []);
      setUnits(data.units || []);
      setMedicalInstitutions(sortMedicalInstitutions(data.medicalInstitutions || []));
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
  async function loadDriverAttendance(year = attendanceYear) {
    if (!/^(20\d{2}|2100)$/.test(String(year))) return;
    try {
      const response = await fetch(`/api/driver-attendance?year=${encodeURIComponent(year)}`);
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '讀取駕駛差勤統計失敗。');
      setDriverAttendance(result);
      setAttendanceMessage({ error: '', success: '' });
    } catch (failure) {
      setAttendanceMessage({ error: failure.message || '讀取駕駛差勤統計失敗。', success: '' });
    }
  }
  useEffect(() => {
    if (window.location.pathname === '/book') window.history.replaceState(null, '', '/booking');
    else if (window.location.pathname !== '/booking') loadData();
  }, []);
  const attendanceRoleKey = authUser?.roleCodes?.join(',') || authUser?.roleCode || '';
  useEffect(() => {
    if (['admin', 'administrative_admin', 'driver'].some((role) => attendanceRoleKey.split(',').includes(role))) loadDriverAttendance(attendanceYear);
  }, [attendanceYear, attendanceRoleKey]);
  useEffect(() => {
    setAttendanceAllowances(Object.fromEntries(driverAttendance.map((row) => [row.driver_person_id, String(row.special_leave_allotted)])));
  }, [driverAttendance]);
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
      setSessionInfo(result.session);
      setActivePage('overview');
      setLoginForm({ username: '', password: '' });
      await loadData();
    } catch (loginError) {
      setLoginMessage(loginError.message || '登入失敗，請稍後再試。');
    } finally {
      setLoginPending(false);
    }
  }
  async function submitPasswordChange(event) {
    event.preventDefault();
    setPasswordChangeMessage({ error: '', success: '' });
    if (passwordChangeForm.newPassword !== passwordChangeForm.confirmPassword) {
      setPasswordChangeMessage({ error: '兩次輸入的新密碼不一致。', success: '' });
      return;
    }
    setSavingPasswordChange(true);
    try {
      const response = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(passwordChangeForm),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '更改密碼失敗，請稍後再試。');
      setPasswordChangeForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setPasswordChangeMessage({ error: '', success: result.message || '密碼已更新。' });
    } catch (failure) {
      setPasswordChangeMessage({ error: failure.message || '更改密碼失敗，請稍後再試。', success: '' });
    } finally {
      setSavingPasswordChange(false);
    }
  }
  function closePasswordChange() {
    if (savingPasswordChange) return;
    setPasswordChangeOpen(false);
    setPasswordChangeForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
    setPasswordChangeMessage({ error: '', success: '' });
  }
  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setAuthUser(null);
    setSessionInfo(null);
    setDashboard(null);
    setRequests([]);
    setDispatches([]);
    setExecutions([]);
    setUnits([]);
    setMedicalInstitutions([]);
    setPersons([]);
    setVehicles([]);
    setAccounts([]);
    setRoles([]);
    setAuditLogs([]);
    setError('');
    setCurrentMonthItineraryStatus({ error: '', success: '', warning: '' });
    setEditingRecord(null);
    setEntityForm({});
    setEntityMessage({ error: '', success: '' });
    setPasswordChangeOpen(false);
    setPasswordChangeForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
    setPasswordChangeMessage({ error: '', success: '' });
    setActivePage('overview');
    setLoading(false);
  }
  async function resetTestData(event) {
    event.preventDefault();
    if (!isAdmin || resetConfirmation !== '重置測試資料' || resettingData) return;
    setResettingData(true);
    setResetMessage({ error: '', success: '' });
    try {
      const response = await fetch('/api/admin/reset-test-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation: resetConfirmation }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `重置資料失敗（${response.status}）`);
      setResetConfirmation('');
      setResetMessage({ error: '', success: result.message || '測試資料已重置。' });
      await loadData({ quiet: true });
    } catch (failure) {
      setResetMessage({ error: failure.message || '重置測試資料失敗。', success: '' });
    } finally {
      setResettingData(false);
    }
  }
  async function dispatchCurrentMonthItineraries() {
    if (dispatchingCurrentMonthItineraries) return;
    setCurrentMonthItineraryStatus({ error: '', success: '', warning: '' });
    setDispatchingCurrentMonthItineraries(true);
    try {
      const response = await fetch('/api/daily-itineraries/dispatch-current-month', { method: 'POST' });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '派發本月固定行程失敗。');
      if (!result.templatesConfigured) {
        setCurrentMonthItineraryStatus({
          error: '每日固定行程四組設定尚未完成，或同方向車輛重複，請先完成設定。',
          success: '',
          warning: result.calendarWarning || '',
        });
        return;
      }
      const createdCount = Number(result.createdDispatchCount || 0);
      const removedCount = Number(result.removedDispatchCount || 0);
      const monthLabel = `${Number(result.year) - 1911}年${result.month}月`;
      setCurrentMonthItineraryStatus({
        error: '',
        success: createdCount || removedCount
          ? `已派發${monthLabel}固定行程：新增 ${createdCount} 張派車單${removedCount ? `，移除放假日未執行派車 ${removedCount} 張` : ''}。`
          : `${monthLabel}沒有新增固定行程派車單，可能已派發或本月沒有剩餘上班日。`,
        warning: result.calendarWarning || '',
      });
      if (createdCount > 0 || removedCount > 0) await loadData({ quiet: true });
    } catch (failure) {
      setCurrentMonthItineraryStatus({ error: failure.message || '派發本月固定行程失敗。', success: '', warning: '' });
    } finally {
      setDispatchingCurrentMonthItineraries(false);
    }
  }
  async function submitExecution(executionSlotNo) {
    setDispatchError('');
    const primaryDispatch = selectedExecutionPrimaryDispatch;
    if (!primaryDispatch) { setDispatchError('請先選擇一張派車單。'); return; }
    if (!primaryDispatch.nextExecutionSlot || primaryDispatch.nextExecutionSlot !== executionSlotNo) {
      setDispatchError('此派車單的執行單號狀態已更新，請重新整理後再試。');
      await loadData({ quiet: true });
      return;
    }
    if (!primaryDispatch.vehicleId) { setDispatchError('此派車單尚未指派車輛，請先完成派車安排。'); return; }
    setCreatingExecutionSlot(executionSlotNo);
    try {
      const response = await fetch('/api/executions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tripDispatchIds: [Number(primaryDispatch.dispatchId)],
          primaryDispatchId: Number(primaryDispatch.dispatchId),
          executionSlotNo,
          vehicleId: Number(primaryDispatch.vehicleId),
          driverPersonId: primaryDispatch.driverId ? Number(primaryDispatch.driverId) : null,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `建立執行單失敗（${response.status}）`);
      setDispatchSuccess(`已為派車單 ${primaryDispatch.requestNo} 建立執行單號 ${executionSlotNo}：${result.executionNo}`);
      setExecutionDetailId(result.id);
      await loadData({ quiet: true });
    } catch (failure) {
      setDispatchError(failure instanceof TypeError
        ? '目前無法連線至派車系統，請稍後再試。'
        : failure.message || '建立執行單失敗，請稍後再試。');
    } finally {
      setCreatingExecutionSlot(null);
    }
  }
  function openLinkedExecution(executionId) {
    setExecutionDetailId(Number(executionId));
    setActivePage('executions');
  }
  function openLinkedDispatch(requestNo) {
    setSearch(requestNo || '');
    setActivePage('dispatches');
  }
  async function cancelExecution(execution) {
    const reason = window.prompt(`取消執行單 ${execution.executionNo} 的原因`);
    if (reason == null || !reason.trim()) return;
    setTripMessage({ error: '', success: '' });
    try {
      const response = await fetch(`/api/executions/${execution.id}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: reason.trim() }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `取消執行單失敗（${response.status}）`);
      setTripMessage({ error: '', success: `執行單 ${execution.executionNo} 已取消，派車明細已可重新安排。` });
      await loadData({ quiet: true });
    } catch (failure) { setTripMessage({ error: failure.message || '取消執行單失敗', success: '' }); }
  }
  async function reopenExecution(execution) {
    const response = await fetch(`/api/executions/${execution.id}/reopen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.message || `重開執行單失敗（${response.status}）`);
    await loadData({ quiet: true });
  }
  async function submitDriverLeave(event) {
    event.preventDefault(); setError('');
    const response = await fetch('/api/driver-leaves', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      driverPersonId: driverLeaveForm.driverPersonId || undefined, leaveType: driverLeaveForm.leaveType, leaveDate: driverLeaveForm.leaveDate,
      leaveHours: Number(driverLeaveForm.leaveHours), startTime: driverLeaveForm.startTime, endTime: driverLeaveForm.endTime,
      substitutePersonId: driverLeaveForm.substitutePersonId || null,
    }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { setError(result.message || '送出請假申請失敗。'); return; }
    setDriverLeaveForm(emptyDriverLeaveForm());
    await loadData({ quiet: true });
  }
  async function submitDriverOvertime(event) {
    event.preventDefault(); setError('');
    const response = await fetch('/api/driver-overtime', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      driverPersonId: driverOvertimeForm.driverPersonId || undefined, overtimeType: driverOvertimeForm.overtimeType, workDate: driverOvertimeForm.workDate,
      startTime: driverOvertimeForm.startTime, endTime: driverOvertimeForm.endTime, hours: Number(driverOvertimeForm.hours), reason: driverOvertimeForm.reason.trim(), executionId: Number(driverOvertimeForm.executionId), dispatchId: Number(driverOvertimeForm.dispatchId),
    }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { setError(result.message || '送出加班紀錄失敗。'); return; }
    setDriverOvertimeForm(emptyDriverOvertimeForm());
    await loadData({ quiet: true });
  }
  async function linkDriverOvertime(recordId, executionId, dispatchId) {
    if (!executionId || !dispatchId) return;
    const response = await fetch(`/api/driver-overtime/${recordId}/link`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ executionId: Number(executionId), dispatchId: Number(dispatchId) }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { setError(result.message || '加班紀錄關聯執行單失敗'); return; }
    setOvertimeLinkSelections((current) => ({ ...current, [recordId]: {} }));
    await loadData({ quiet: true });
  }
  async function saveDriverAllowance(driverPersonId) {
    setSavingAllowanceId(driverPersonId); setAttendanceMessage({ error: '', success: '' });
    try {
      const response = await fetch('/api/driver-attendance/allowance', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ driverPersonId, year: Number(attendanceYear), allottedHours: Number(attendanceAllowances[driverPersonId] ?? 0) }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '儲存特休額度失敗。');
      await loadDriverAttendance(attendanceYear);
      setAttendanceMessage({ error: '', success: '特休額度已儲存。' });
    } catch (failure) { setAttendanceMessage({ error: failure.message || '儲存特休額度失敗。', success: '' }); }
    finally { setSavingAllowanceId(null); }
  }
  async function reviewDriverRecord(kind, id, status) {
    const response = await fetch(`/api/driver-${kind}/${id}/review`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) });
    const result = await response.json();
    if (!response.ok) { setError(result.message || '審核失敗'); return; }
    await loadData({ quiet: true });
    if (['admin', 'administrative_admin'].some((role) => (authUser?.roleCodes || [authUser?.roleCode]).includes(role))) await loadDriverAttendance(attendanceYear);
  }
  async function requestAction(request, action, body) {
    const url = action === 'status' ? `/api/requests/${request.id}/status`
      : action === 'review' ? `/api/requests/${request.id}/cancellation-review`
        : action === 'void' ? `/api/requests/${request.id}/void`
          : `/api/requests/${request.id}/cancel`;
    try {
      const response = await fetch(url, { method: action === 'status' ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '派車單操作失敗');
      await loadData({ quiet: true });
    } catch (actionError) { setError(actionError.message); }
  }
  function printSavedRequest(request) {
    const values = {
      unitId: request.unitId || request.unit_id, requesterName: request.requester_name || request.created_by_name || request.requesterName || '',
      selfDrive: request.bookingType === 'self_drive' || request.booking_type === 'self_drive' ? 'yes' : 'no',
      hasInfectiousDisease: request.hasInfectiousDisease || request.has_infectious_disease ? 'yes' : 'no',
      useDate: getTaipeiDocumentDateTime(request.startTime || request.start_time).date,
      startTime: getTaipeiDocumentDateTime(request.startTime || request.start_time).time, endTime: getTaipeiDocumentDateTime(request.endTime || request.end_time).time,
      requestCategory: request.requestCategory || request.request_category || '',
      caseNo: request.caseNo || request.case_no || '',
      residentName: request.residentName || request.resident_name || '', paymentType: request.paymentType || request.payment_type || '',
      businessReason: request.businessReason || request.business_reason || '',
      destination: request.destination || '', notes: request.notes || '',
    };
    const record = { request, values, unitName: request.unit_name || request.unitName || '', medicalInstitutionName: request.medical_institution_name || request.medicalInstitutionName || '' };
    setPrintRequest(record);
    document.body.classList.add('request-paper-print');
    setTimeout(() => window.print(), 100);
    window.addEventListener('afterprint', () => { document.body.classList.remove('request-paper-print'); setPrintRequest(null); }, { once: true });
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
          name: (personForm.driverSource === 'vendor' ? '廠方人員' : personForm.name).trim(),
          driverSource: personForm.driverSource,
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
  function openRequestDateChange(request) {
    setDateChangeRequest(request);
    setDateChangeValue(getTaipeiDocumentDateTime(request.startTime || request.start_time).date);
    setDateChangeError('');
  }
  async function submitRequestDateChange(event) {
    event.preventDefault();
    setDateChangeError('');
    setSavingDateChange(true);
    try {
      const response = await fetch(`/api/requests/${dateChangeRequest.id}/schedule-date`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: dateChangeValue }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '修改用車日期失敗');
      setDispatchSuccess(`派車單 ${dateChangeRequest.requestNo} 已調整用車日期；原紙本申請內容不變。`);
      setDateChangeRequest(null);
      await loadData({ quiet: true });
    } catch (failure) {
      setDateChangeError(failure.message || '修改用車日期失敗，請稍後再試。');
    } finally {
      setSavingDateChange(false);
    }
  }
  async function saveDispatchAssignment(dispatchId, payload) {
    const response = await fetch(`/api/dispatches/${dispatchId}/reassign`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.message || `\u5b89\u6392\u6d3e\u8eca\u5931\u6557\uff08${response.status}\uff09`);
    return result;
  }
  async function submitDispatch(event, request) {
    event.preventDefault(); setDispatchError(''); setDispatchSuccess('');
    if (parseTaipeiInstant(dispatchForm.scheduledEndTime) <= parseTaipeiInstant(dispatchForm.scheduledStartTime)) {
      setDispatchError('\u6d3e\u8eca\u7d50\u675f\u6642\u9593\u5fc5\u9808\u665a\u65bc\u958b\u59cb\u6642\u9593\u3002'); return;
    }
    setSavingDispatch(true);
    try {
      const driverPersonId = request.bookingType === 'self_drive' ? null : Number(dispatchForm.driverPersonId);
      const result = await saveDispatchAssignment(request.pendingDispatchId, {
        vehicleId:Number(dispatchForm.vehicleId), driverPersonId,
        scheduledStartTime:`${dispatchForm.scheduledStartTime.replace('T',' ')}:00`,
        scheduledEndTime:`${dispatchForm.scheduledEndTime.replace('T',' ')}:00`, notes:dispatchForm.notes.trim(),
      });
      setDispatchSuccess(`\u6d3e\u8eca\u55ae ${request.requestNo} \u5df2\u5b89\u6392\u3002`);
      setAssigningRequestId(null); await loadData({quiet:true});
    } catch (failure) { setDispatchError(failure.message||'\u5b89\u6392\u6d3e\u8eca\u5931\u6557\uff0c\u8acb\u7a0d\u5f8c\u518d\u8a66\u3002'); }
    finally { setSavingDispatch(false); }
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
      setEntityForm({ plateNo: record.plate_no || '', vehicleType: vehicleTypeOptions.includes(record.vehicle_type) ? record.vehicle_type : '', seats: String(record.seats || ''), status: record.status || 'available' });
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
      setTripMessage({ error: '', success: '已取消派車單重新回到待安排清單。' });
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
      scheduledStartTime: toDateTimeInput(dispatch.scheduledStartTime || dispatch.legs?.find((leg) => leg.legType === 'outbound')?.scheduledStartTime || dispatch.legs?.[0]?.scheduledStartTime),
      scheduledEndTime: toDateTimeInput(dispatch.scheduledEndTime || dispatch.legs?.find((leg) => leg.legType === 'outbound')?.scheduledEndTime || dispatch.legs?.[0]?.scheduledEndTime),
      notes: dispatch.notes || '',
    });
  }
  async function submitReassignment(event, dispatch) {
    event.preventDefault();
    setReassignmentError('');
    setReassignmentSuccess('');
    if (parseTaipeiInstant(reassignmentForm.scheduledEndTime) <= parseTaipeiInstant(reassignmentForm.scheduledStartTime)) {
      setReassignmentError('\u6d3e\u8eca\u7d50\u675f\u6642\u9593\u5fc5\u9808\u665a\u65bc\u958b\u59cb\u6642\u9593\u3002');
      return;
    }
    try {
      const result = await saveDispatchAssignment(dispatch.id, {
        vehicleId: Number(reassignmentForm.vehicleId),
        driverPersonId: reassignmentForm.driverPersonId ? Number(reassignmentForm.driverPersonId) : null,
        scheduledStartTime: `${reassignmentForm.scheduledStartTime.replace('T', ' ')}:00`,
        scheduledEndTime: `${reassignmentForm.scheduledEndTime.replace('T', ' ')}:00`,
        notes: reassignmentForm.notes.trim(),
      });
      setReassignmentSuccess('\u6d3e\u8eca\u55ae\u5df2\u5b89\u6392\u66f4\u65b0\u3002');
      setReassigningDispatchId(null);
      setTripMessage({ error: '', success: '\u6d3e\u8eca\u5df2\u66f4\u65b0\u3002' });
      await loadData({ quiet: true });
    } catch (failure) {
      setReassignmentError(failure.message || '\u66f4\u65b0\u6d3e\u8eca\u5931\u6557\u3002');
    }
  }
  function openDestinationForm(dispatch) {
    const leg = dispatch.legs?.find((item) => item.legType === 'outbound') || dispatch.legs?.[0];
    setEditingDestinationId(dispatch.id);
    setDestinationForm({ destination: leg?.destination || '', reason: '' });
    setDestinationError('');
  }
  async function submitDestinationChange(event, dispatch) {
    event.preventDefault(); setDestinationError('');
    try {
      const response = await fetch(`/api/dispatches/${dispatch.id}/destination`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(destinationForm) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '修正目的地失敗');
      setEditingDestinationId(null); setTripMessage({ error: '', success: '目的地已更新，派車單與列印資料同步更新。' }); await loadData({ quiet: true });
    } catch (failure) { setDestinationError(failure.message || '修正目的地失敗'); }
  }
  const roleCodes = authUser?.roleCodes || (authUser?.roleCode ? [authUser.roleCode] : []);
  const hasRole = (...codes) => codes.some((code) => roleCodes.includes(code));
  const isAdmin = hasRole('admin');
  const canOperateFleet = hasRole('admin', 'administrative_admin', 'dispatcher', 'driver');
  const canExecuteTrips = hasRole('admin', 'administrative_admin', 'dispatcher', 'driver');
  const canManageDriverRecords = hasRole('admin', 'administrative_admin');
  const canDispatchCurrentMonthItineraries = hasRole('admin', 'administrative_admin', 'dispatcher');
  const canEditDestination = hasRole('admin', 'administrative_admin', 'dispatcher');
  const canViewDriverAttendance = canManageDriverRecords || hasRole('driver');
  const canViewReports = hasRole('admin', 'administrative_admin', 'dispatcher');
  const dispatchPages = ['overview','requests','dispatches','executions','dispatch-history'];
  const rolePages = {
    admin: navigation.map((item) => item.id),
    administrative_admin: [...dispatchPages,'driver-leave','driver-overtime','driver-attendance','reports','master-data','master-accounts','master-data-2'],
    dispatcher: [...dispatchPages,'reports'],
    driver: [...dispatchPages,'driver-leave','driver-overtime','driver-attendance'],
  };
  const visiblePageIds = new Set(roleCodes.flatMap((role) => rolePages[role] || []));
  const visibleNavigation = navigation.filter((item) => visiblePageIds.has(item.id));
  const canManageMasterData = hasRole('admin', 'administrative_admin');
  const pageTitle = navigation.find((item) => item.id === activePage)?.label || '車隊管理';
  const activeUnits = units.filter((unit) => unit.status === 'active');
  const bookingUnits = activeUnits;
  const activePersons = persons.filter((person) => person.status === 'active');
  const availableVehicles = vehicles.filter((vehicle) => vehicle.status === 'available');
  const isDriver = (person) => Boolean(person?.is_eligible_driver);
  const activeDrivers = activePersons.filter(isDriver);
  const filteredUnits = units.filter((unit) => `${unit.name}`.toLowerCase().includes(search.toLowerCase()));
  const filteredPersons = persons.filter((person) => `${person.name}`.toLowerCase().includes(search.toLowerCase()));
  const filteredVehicles = vehicles.filter((vehicle) => `${vehicle.plate_no} ${vehicle.vehicle_type}`.toLowerCase().includes(search.toLowerCase()));
  const filteredInstitutions = medicalInstitutions.filter((item) => item.name.toLowerCase().includes(search.toLowerCase()));
  const waitingRequests = requests.filter((request) => ['submitted', 'pending', 'needs_correction', 'pending_correction', 'cancellation_requested'].includes(request.status));
  const activeTrips = dispatches.filter((dispatch) => ['assigned', 'in_progress'].includes(dispatch.tripStatus || dispatch.dispatchStatus))
    .sort((first, second) => {
      const firstStart = parseTaipeiInstant(first.scheduledStartTime || first.legs?.find((leg) => leg.legType === 'outbound')?.scheduledStartTime || '').getTime();
      const secondStart = parseTaipeiInstant(second.scheduledStartTime || second.legs?.find((leg) => leg.legType === 'outbound')?.scheduledStartTime || '').getTime();
      return (Number.isNaN(firstStart) ? Number.POSITIVE_INFINITY : firstStart) - (Number.isNaN(secondStart) ? Number.POSITIVE_INFINITY : secondStart);
    });
  const completedTrips = executions.filter((execution) => execution.status === 'completed');
  const requestsById = new Map(requests.map((request) => [Number(request.id), request]));
  const getRequestAssignedVehicleType = (request) => dispatches.find((dispatch) =>
    Number(dispatch.requestId) === Number(request.id)
    || (dispatch.legs || []).some((leg) => (leg.requests || []).some((linked) => linked.requestNo === request.requestNo))
  )?.vehicleType || '';
  const executionDispatchCandidates = dispatches
    .flatMap((dispatch) => {
      const legs = dispatch.legs || [];
      const outboundLeg = legs.find((leg) => leg.legType === 'outbound') || legs[0];
      const activeLinks = (outboundLeg?.executionLinks || [])
        .filter((link) => link.active)
        .filter((link) => link.status !== 'cancelled');
      const linksByExecution = [...new Map(activeLinks.map((link) => [Number(link.id), link])).values()];
      const executionCount = linksByExecution.length;
      const dailyItineraryType = (outboundLeg?.requests || [])
        .map((request) => request.dailyItineraryType || request.daily_itinerary_type)
        .find(Boolean);
      const maxExecutionCount = dailyItineraryType ? 1 : 2;
      const occupiedSlots = new Set(linksByExecution.map((link) => Number(link.slotNo)));
      const nextExecutionSlot = Array.from({ length: maxExecutionCount }, (_, index) => index + 1)
        .find((slotNo) => !occupiedSlots.has(slotNo)) || null;
      const availableExecutionSlots = nextExecutionSlot ? [nextExecutionSlot] : [];
      if (!outboundLeg
        || !['assigned', 'in_progress', 'completed'].includes(dispatch.dispatchStatus || dispatch.tripStatus)) return [];
      return [{
        id: String(dispatch.id),
        dispatchLegId: Number(outboundLeg.id),
        dispatchId: Number(dispatch.id),
        executionCount,
        executionLinks: linksByExecution.sort((first, second) => Number(first.slotNo) - Number(second.slotNo)),
        executionNumbers: linksByExecution.map((link) => link.executionNo).filter(Boolean),
        dailyItineraryType,
        maxExecutionCount,
        nextExecutionSlot,
        availableExecutionSlots,
        requestNo: dispatch.request_no,
        residentNames: [...new Set((outboundLeg.requests || [])
          .map((request) => request.residentName || request.resident_name || request.passengerName || request.passenger_name)
          .filter(Boolean))],
        subject: getDispatchSubject((outboundLeg.requests || []).map((request) =>
          ({ ...requestsById.get(Number(request.id)), ...request }))),
        vehicleId: dispatch.vehicleId,
        driverId: dispatch.driverPersonId,
        scheduledStartTime: outboundLeg.scheduledStartTime || dispatch.scheduledStartTime,
        scheduledEndTime: outboundLeg.scheduledEndTime || dispatch.scheduledEndTime,
        scheduledDate: getTaipeiDocumentDateTime(outboundLeg.scheduledStartTime || dispatch.scheduledStartTime).date,
        destination: outboundLeg.destination || '',
      }];
    })
    .filter((dispatch) => Boolean(dispatch.scheduledDate))
    .sort((first, second) => first.scheduledDate.localeCompare(second.scheduledDate)
      || String(first.requestNo).localeCompare(String(second.requestNo), 'zh-TW'));
  const executionCreateCandidates = executionDispatchCandidates.filter(shouldShowExecutionCreateCandidate);
  const selectedExecutionPrimaryDispatch = executionCreateCandidates.find((dispatch) =>
    String(dispatch.dispatchId) === executionCreateForm.dispatchId);
  const filteredExecutions = executions.filter((execution) => {
    const legs = execution.legs || [];
    const dispatchNumbers = legs.flatMap((leg) => (leg.dispatches || []).flatMap((item) => item.requestNumbers || [item.requestNo])).filter(Boolean).join(' ');
    const matchesQuery = !executionFilters.query || `${execution.executionNo || ''} ${dispatchNumbers}`.toLowerCase().includes(executionFilters.query.toLowerCase());
    const hasActualAssignment = (leg) => Number(leg.slotNo || (leg.legType === 'return' ? 2 : 1)) !== 2 || leg.assignmentConfirmed;
    return matchesQuery && (!executionFilters.status || execution.status === executionFilters.status)
      && (!executionFilters.vehicleId || legs.some((leg) => hasActualAssignment(leg) && String(leg.vehicleId || '') === executionFilters.vehicleId))
      && (!executionFilters.driverId || legs.some((leg) => hasActualAssignment(leg) && String(leg.driverPersonId || '') === executionFilters.driverId))
      && (!executionFilters.date || legs.some((leg) => String(leg.scheduledStartTime || '').slice(0, 10) === executionFilters.date));
  });

  const selectedExecution = executions.find((execution) => Number(execution.id) === Number(executionDetailId));
  const executionRows = filteredExecutions.flatMap((execution) =>
    (execution.legs || []).map((leg) => ({ execution, leg })));
  const executionPage = getPageSlice(executionRows, listPages.executions);
  const pendingDispatchRequests = dispatches.filter((dispatch) => dispatch.dispatchStatus === 'pending_assignment')
    .map((dispatch) => ({ ...(requestsById.get(Number(dispatch.requestId)) || {}), pendingDispatchId: dispatch.id }))
    .filter((request) => request.id && ['submitted', 'pending'].includes(request.status));
  const filteredPendingDispatchRequests = pendingDispatchRequests.filter((request) => {
    return (!pendingRequestFilters.requestNo || String(request.requestNo || '').toLowerCase().includes(pendingRequestFilters.requestNo.toLowerCase()))
      && (!pendingRequestFilters.unit || String(request.unit_name || request.unitName || '') === pendingRequestFilters.unit)
      && (!pendingRequestFilters.date || String(request.startTime || request.start_time || '').slice(0, 10) === pendingRequestFilters.date);
  }).sort((first, second) => parseTaipeiInstant(first.startTime || first.start_time) - parseTaipeiInstant(second.startTime || second.start_time));
  const filteredRequests = requests.filter((request) => {
    const linkedDispatches = dispatches.filter((dispatch) => Number(dispatch.requestId) === Number(request.id)
      || (dispatch.legs || []).some((leg) => (leg.requests || []).some((linked) => linked.requestNo === request.requestNo)));
    return (!requestFilters.requestNo || String(request.requestNo || '').toLowerCase().includes(requestFilters.requestNo.toLowerCase()))
      && (!requestFilters.unit || String(request.unit_name || request.unitName || '') === requestFilters.unit)
      && (!requestFilters.vehicleId || linkedDispatches.some((dispatch) => String(dispatch.vehicle_id || dispatch.vehicleId || '') === requestFilters.vehicleId))
      && (!requestFilters.date || String(request.startTime || request.start_time || '').slice(0, 10) === requestFilters.date);
  });
  const filteredDispatches = dispatches.filter((dispatch) => dispatch.dispatchStatus !== 'pending_assignment').filter((dispatch) => {
    const executionLinks = [...new Map((dispatch.legs || [])
      .flatMap((leg) => (leg.executionLinks || []).filter((link) => link.active && link.status !== 'cancelled'))
      .map((link) => [Number(link.id), link])).values()];
    const executionNumbers = executionLinks.map((link) => link.executionNo).filter(Boolean);
    const text = `${dispatch.id || ''} #${dispatch.id || ''} ${dispatch.request_no || ''} ${executionNumbers.join(' ')} ${dispatch.plate_no || ''} ${dispatch.driver_name || ''}`.toLowerCase();
    const request = requestsById.get(Number(dispatch.requestId));
    const schedule = dispatch.legs?.find((leg) => leg.legType === 'outbound') || dispatch.legs?.[0];
    const start = dispatch.scheduledStartTime || schedule?.scheduledStartTime;
    return text.includes(search.toLowerCase())
      && (!requestFilters.requestNo || `${dispatch.request_no || request?.requestNo || ''} ${executionNumbers.join(' ')}`.toLowerCase().includes(requestFilters.requestNo.toLowerCase()))
      && (!requestFilters.unit || String(request?.unit_name || request?.unitName || '') === requestFilters.unit)
      && (!requestFilters.vehicleId || String(dispatch.vehicle_id || dispatch.vehicleId || '') === requestFilters.vehicleId)
      && (!requestFilters.date || String(start || '').slice(0, 10) === requestFilters.date);
  }).sort((first, second) => {
    const firstLeg = first.legs?.find((leg) => leg.legType === 'outbound') || first.legs?.[0];
    const secondLeg = second.legs?.find((leg) => leg.legType === 'outbound') || second.legs?.[0];
    const timeDifference = parseTaipeiInstant(first.scheduledStartTime || firstLeg?.scheduledStartTime)
      - parseTaipeiInstant(second.scheduledStartTime || secondLeg?.scheduledStartTime);
    return timeDifference || String(first.request_no || '').localeCompare(String(second.request_no || ''), 'zh-TW');
  });
  const requestPage = getPageSlice(filteredRequests, listPages.requests);
  const pendingPage = getPageSlice(filteredPendingDispatchRequests, listPages.pending);
  const dispatchPage = getPageSlice(filteredDispatches, listPages.dispatches);
  const driverLeavePage = getPageSlice(driverLeaves, listPages.driverLeaves);
  const driverOvertimePage = getPageSlice(driverOvertime, listPages.driverOvertime);
  const calendarDates = [calendarDate];
  const calendarRange = getCalendarRange(calendarDates);
  const calendarDispatches = selectCalendarDispatches(dispatches, requestsById, calendarRange, search)
    .filter((dispatch) => {
      const request = requestsById.get(Number(dispatch.requestId));
      return (!calendarFilters.requestNo || String(dispatch.request_no || '').toLowerCase().includes(calendarFilters.requestNo.toLowerCase()))
        && (!calendarFilters.unit || String(request?.unit_name || request?.unitName || '') === calendarFilters.unit)
        && (!calendarFilters.vehicleId || String(dispatch.vehicle_id || dispatch.vehicleId || '') === calendarFilters.vehicleId);
    })
    .sort((first, second) => parseTaipeiInstant(first.scheduledStartTime) - parseTaipeiInstant(second.scheduledStartTime));
  const calendarPeriodLabel = calendarDateLabel(calendarDate, { year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'long' });
  const filteredDispatchAuditLogs = auditLogs
    .filter((audit) => audit.entityType === 'dispatch')
    .filter((audit) => {
      const dispatch = dispatches.find((item) => Number(item.id) === Number(audit.entityId));
      return `${dispatch?.request_no || ''} ${audit.action} ${audit.actor} ${audit.details} ${audit.notes || ''}`.toLowerCase().includes(search.toLowerCase());
    });
  const auditPage = getPageSlice(filteredDispatchAuditLogs, listPages.audit);
  const filteredCompletedTrips = completedTrips.filter((execution) => {
    const legs = execution.legs || [];
    const linkedText = legs.flatMap((leg) => (leg.dispatches || []).flatMap((dispatch) => [
      dispatch.requestNo,
      dispatch.departureLocation,
      dispatch.destination,
      ...(dispatch.requests || []).flatMap((request) => [request.requestNo, request.unitName, request.purpose]),
    ])).join(' ');
    const text = `${execution.executionNo || ''} ${linkedText} ${legs.map((leg) => `${leg.plateNo || ''} ${leg.driverName || ''}`).join(' ')}`.toLowerCase();
    return text.includes(search.toLowerCase());
  });
  const filteredRoles = roles.filter((role) => `${role.name} ${role.description || ''}`.toLowerCase().includes(search.toLowerCase()));
  const filteredAccounts = accounts.filter((account) => `${account.username} ${account.email || ''} ${(account.role_names || []).join(' ')} ${account.person_name || ''}`.toLowerCase().includes(search.toLowerCase()));
  const masterListTitles = { units: '單位資料', persons: '人員資料', vehicles: '車輛資料', institutions: '常用醫療院所', roles: '角色列表', accounts: '帳號列表' };
  const masterListCounts = { units: filteredUnits.length, persons: filteredPersons.length, vehicles: filteredVehicles.length, institutions: filteredInstitutions.length, roles: filteredRoles.length, accounts: filteredAccounts.length };
  const openMasterListDetail = (list) => { setSearch(''); setMasterListDetail(list); };
  const sharedMileageRepresentatives = getSharedLegMileageRepresentatives(executions);
  const uniqueJoined = (values) => [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))].join('、');
  const approvedOvertimeHoursByExecutionDispatch = new Map();
  for (const overtime of driverOvertime.filter((row) => row.status === 'approved' && row.dispatch_id != null)) {
    const key = `${Number(overtime.execution_id)}:${Number(overtime.dispatch_id)}`;
    approvedOvertimeHoursByExecutionDispatch.set(key, (approvedOvertimeHoursByExecutionDispatch.get(key) || 0) + Number(overtime.hours || 0));
  }
  const scheduledTimeRange = (start, end) => {
    if (!start || !end) return '';
    const startValue = getTaipeiDocumentDateTime(start);
    const endValue = getTaipeiDocumentDateTime(end);
    return `${startValue.time}–${endValue.time}`;
  };
  const reportBaseRows = completedTrips.flatMap((execution) => (execution.legs || []).map((leg) => {
    const dispatchesForLeg = leg.dispatches || [];
    const reqs = [...new Map(dispatchesForLeg.flatMap((dispatch) => dispatch.requests || []).map((request) => [Number(request.id), { ...requestsById.get(Number(request.id)), ...request }])).values()];
    const date = String(leg.scheduledStartTime || '').slice(0, 10);
    const unitNames = uniqueJoined(reqs.map((request) => request.unitName || request.unit_name));
    const caseNos = uniqueJoined(reqs.map((request) => request.caseNo || request.case_no));
    const names = uniqueJoined(reqs.map((request) => request.residentName || request.resident_name || request.passengerName || request.passenger_name));
    const dispatchNos = uniqueJoined(dispatchesForLeg.map((dispatch) => dispatch.requestNo || dispatch.request_no));
    const dispatchDetails = dispatchesForLeg.map((dispatch) => {
      const dispatchRequests = dispatch.requests || [];
      const dispatchLocations = getDispatchLocationDetails([dispatch]);
      const dailyItineraryType = dispatchRequests.find((request) => request.dailyItineraryType || request.daily_itinerary_type)?.dailyItineraryType
        || dispatchRequests.find((request) => request.dailyItineraryType || request.daily_itinerary_type)?.daily_itinerary_type;
      const isDailyItinerary = Boolean(dailyItineraryType);
      const isOfficialBusiness = dispatchRequests.some((request) => getRequestCategoryCode(request) === 'official_business');
      const peerResidents = uniqueJoined(dispatchesForLeg
        .filter((peer) => Number(peer.id || peer.dispatchId) !== Number(dispatch.id || dispatch.dispatchId))
        .flatMap((peer) => (peer.requests || []).map((request) =>
          request.residentName || request.resident_name || request.passengerName || request.passenger_name)));
      const sharedResidents = uniqueJoined((leg.sharedExecutions || []).flatMap((shared) => shared.residentNames || []));
      const carpoolNames = uniqueJoined([peerResidents, sharedResidents]);
      const resident = uniqueJoined(dispatchRequests.map((request) =>
        request.residentName || request.resident_name || request.passengerName || request.passenger_name));
      const category = [...new Set(dispatchRequests.map(getRequestCategoryLabel).filter(Boolean))].join('、');
      const daycareGeneralReason = uniqueJoined(dispatchRequests
        .filter((request) => getRequestCategoryCode(request) === 'daycare')
        .map((request) => request.businessReason || request.business_reason));
      const dispatchExecutionSlot = Number(dispatch.executionSlotNo || leg.slotNo || (leg.legType === 'return' ? 2 : 1));
      const transportFee = dispatch.transportFeeManual
        ? dispatch.transportFee == null ? null : Number(dispatch.transportFee)
        : getAutomaticDispatchTransportFee(dispatch, leg, dispatchesForLeg, executionDispatchCandidates, vehicles);
      const actualVehicleType = vehicles.find((vehicle) => Number(vehicle.id) === Number(leg.vehicleId))?.vehicle_type
        || leg.vehicleType
        || '';
      const hasBillableVehicleType = actualVehicleType === '復康巴士'
        || (actualVehicleType === '救護車' && dispatchRequests.some((request) =>
          ['outpatient', 'discharge'].includes(getRequestCategoryCode(request))));
      const trafficEligible = !isOfficialBusiness && !isDailyItinerary
        && !daycareGeneralReason.split('、').some((reason) => ['接日照', '送日照'].includes(reason))
        && hasBillableVehicleType && Number(transportFee) > 0;
      return {
        dispatchId: Number(dispatch.id),
        dispatchNo: dispatch.requestNo || dispatch.request_no || '',
        dispatchLegId: Number(dispatch.dispatchLegId),
        dispatchLegIds: (dispatch.dispatchLegIds || [dispatch.dispatchLegId]).map(Number).filter(Number.isInteger),
        resident: isDailyItinerary ? '' : resident,
        unitNames: uniqueJoined(dispatchRequests.map((request) => request.unitName || request.unit_name)),
        caseNos: uniqueJoined(dispatchRequests.map((request) => request.caseNo || request.case_no)),
        clinic: isOfficialBusiness ? '' : uniqueJoined(dispatchRequests.map((request) => request.medicalInstitutionName || request.medical_institution_name)),
        reason: isDailyItinerary
          ? dailyItineraryLabels[dailyItineraryType]
          : uniqueJoined(dispatchRequests.map(getRequestBusinessReason)),
        location: isDailyItinerary
          ? '市區'
          : dispatchRequests.some((request) => getRequestCategoryCode(request) === 'daycare')
            ? '市區'
            : isOfficialBusiness
              ? uniqueJoined(dispatchLocations.map((location) => location.destination))
              : '',
        category,
        destinationChangeReason: uniqueJoined(dispatchLocations.map((location) => location.destinationChangeReason)),
        scheduledTripTime: scheduledTimeRange(dispatch.scheduledStartTime, dispatch.scheduledEndTime),
        coPassenger1: dispatchExecutionSlot === 1 ? carpoolNames : '',
        coPassenger2: dispatchExecutionSlot === 2 ? carpoolNames : '',
        mileage: dispatch.mileage == null ? null : Number(dispatch.mileage),
        transportFee: isDailyItinerary ? '' : transportFee,
        fuelLiters: dispatch.fuelLiters == null ? null : Number(dispatch.fuelLiters),
        paperOvertime: approvedOvertimeHoursByExecutionDispatch.get(`${Number(execution.id)}:${Number(dispatch.id)}`) || 0,
        trafficEligible,
      };
    });
    const drivers = leg.driverName || '';
    const plates = leg.plateNo || '';
    const dispatchLocations = getDispatchLocationDetails(dispatchesForLeg);
    const route = uniqueJoined(dispatchLocations.map((location) => location.destination));
    const destinationChangeReason = uniqueJoined(dispatchLocations.map((location) => location.destinationChangeReason));
    const tripTime = leg.actualTime || scheduledTimeRange(leg.scheduledStartTime, leg.scheduledEndTime);
    const distance = leg.startMileage != null && leg.endMileage != null ? Math.max(0, Number(leg.endMileage) - Number(leg.startMileage)) : null;
    const sharedResidents = uniqueJoined((leg.sharedExecutions || []).flatMap((shared) => shared.residentNames || []));
    const slotNo = Number(leg.slotNo || (leg.legType === 'return' ? 2 : 1));
    const category = [...new Set(reqs.map(getRequestCategoryLabel).filter(Boolean))].join('\u3001');
    const dailyItineraryType = reqs.find((request) => request.dailyItineraryType || request.daily_itinerary_type)?.dailyItineraryType
      || reqs.find((request) => request.dailyItineraryType || request.daily_itinerary_type)?.daily_itinerary_type;
    const isDailyItinerary = Boolean(dailyItineraryType);
    const officialBusiness = reqs.some((request) => getRequestCategoryCode(request) === 'official_business');
    const clinic = officialBusiness || isDailyItinerary ? '' : uniqueJoined(reqs.map((request) => request.medicalInstitutionName || request.medical_institution_name));
    const reason = isDailyItinerary ? dailyItineraryLabels[dailyItineraryType] : uniqueJoined(reqs.map(getRequestBusinessReason));
    const location = isDailyItinerary
      ? '市區'
      : reqs.some((request) => getRequestCategoryCode(request) === 'daycare')
        ? '市區'
        : officialBusiness ? route : '';
    return {
      id: `${execution.id}-${leg.id}`,
      executionId: execution.id,
      executionNo: execution.executionNo,
      legId: Number(leg.id),
      slotNo,
      sharedMileageGroup: getSharedLegMileageGroup(leg, sharedMileageRepresentatives),
      dispatchNos,
      dispatchDetails,
      date,
      tripTime,
      unitNames,
      caseNos,
      names,
      drivers,
      plates,
      route,
      location,
      destinationChangeReason,
      distance,
      mileage: distance,
      fee: isDailyItinerary ? '' : Number(leg.transportFee) || 0,
      fuel: Number(leg.fuelLiters) || 0,
      paperOvertime: Number(leg.overtimeHours) || 0,
      coPassenger1: slotNo === 1 ? sharedResidents : '',
      coPassenger2: slotNo === 2 ? sharedResidents : '',
      category,
      clinic,
      reason,
      legs: [leg],
      keywordText: `${execution.executionNo} ${dispatchNos} ${caseNos} ${names} ${drivers} ${route}`.toLowerCase(),
    };
  }));
  const dispatchReportBaseRows = buildDispatchOrderReportRows(reportBaseRows);
  const reportRowsFor = (key, filter = reportFilters[key]) => {
    const matchingRows = reportRowsMatching(key, dispatchReportBaseRows, filter);
    return mergeDispatchOrderReportRows(deduplicateSharedLegMileages(matchingRows));
  };
  const reportRowsMatching = (key, rows, filter = reportFilters[key]) => rows.filter((row) => {
      const filterDate = row.filterDate || row.date;
      if (filter.startDate && filterDate < filter.startDate) return false;
      if (filter.endDate && filterDate > filter.endDate) return false;
      if (filter.unitId !== 'all') {
        const selectedUnit = units.find((unit) => String(unit.id) === filter.unitId);
        const matchesUnit = row.dispatchOrderId != null
          ? Boolean(selectedUnit && String(row.unitNames || '').split('、').includes(selectedUnit.name))
          : row.legs.some((leg) => (leg.dispatches || []).some((dispatch) => (dispatch.requests || []).some((request) => String(request.unitId || request.unit_id || '') === filter.unitId || (selectedUnit && (request.unitName || request.unit_name) === selectedUnit.name))));
        if (!matchesUnit) return false;
      }
      return !filter.keyword || row.keywordText.includes(filter.keyword.trim().toLowerCase());
    });
  const driverReportBaseRows = buildDriverReportRows(reportBaseRows);
  const driverReportRowsFor = (filter = reportFilters.driver) => applyDriverReportMileage(driverReportBaseRows, reportRowsMatching('driver', driverReportBaseRows, filter));
  const overtimeReportRows = driverOvertime.filter((row) => row.status === 'approved').flatMap((row) => {
    const execution = executions.find((item) => Number(item.id) === Number(row.execution_id));
    const baseRows = reportBaseRows.filter((item) => Number(item.executionId) === Number(row.execution_id));
    const driverRows = baseRows.filter((item) => item.legs.some((leg) => Number(leg.driverPersonId) === Number(row.driver_person_id)));
    if (row.execution_id && !driverRows.length) return [];
    const linkedDetails = [...new Map(driverRows.flatMap((item) => item.dispatchDetails)
      .map((dispatch) => [String(dispatch.dispatchId), dispatch])).values()];
    const linkedDispatch = getOvertimeDispatchDetail(row, linkedDetails);
    const base = driverRows[0] || baseRows[0];
    const overtimeRow = {
      ...row,
      executionNo: row.execution_no || execution?.executionNo || '',
      dispatchNos: linkedDispatch?.dispatchNo || uniqueJoined(linkedDetails.map((item) => item.dispatchNo)),
      unitNames: linkedDispatch?.unitNames || uniqueJoined(driverRows.map((item) => item.unitNames)),
      caseNos: linkedDispatch?.caseNos || uniqueJoined(driverRows.map((item) => item.caseNos)),
      names: linkedDispatch?.resident || uniqueJoined(driverRows.map((item) => item.names)),
      drivers: row.driver_name || '',
      plates: uniqueJoined(driverRows.map((item) => item.plates)),
      route: linkedDispatch?.location || uniqueJoined(driverRows.map((item) => item.route)),
      location: linkedDispatch?.location || uniqueJoined(driverRows.map((item) => item.location)),
      destinationChangeReason: linkedDispatch?.destinationChangeReason || uniqueJoined(driverRows.map((item) => item.destinationChangeReason)),
      category: linkedDispatch?.category || uniqueJoined(driverRows.map((item) => item.category)),
      clinic: linkedDispatch?.clinic || uniqueJoined(driverRows.map((item) => item.clinic)),
      reason: linkedDispatch?.reason || uniqueJoined(driverRows.map((item) => item.reason)),
      tripTime: linkedDispatch?.scheduledTripTime || uniqueJoined(driverRows.map((item) => item.tripTime)),
      dispatchDetails: linkedDispatch ? [linkedDispatch] : [],
      overtimeTimeRange: `${formatClock(row.start_time)}–${formatClock(row.end_time)}`,
      date: String(row.work_date || '').slice(0, 10),
      id: row.id || base?.id,
    };
    return linkedDispatch ? buildDispatchOrderReportRows([overtimeRow]) : [overtimeRow];
  });
  const getOvertimeReportRows = (filter = reportFilters.overtime) => overtimeReportRows.filter((row) => (
    (!filter.startDate || row.date >= filter.startDate)
      && (!filter.endDate || row.date <= filter.endDate)
      && (filter.unitId === 'all' || String(row.unitNames).includes(units.find((unit) => String(unit.id) === filter.unitId)?.name || '###'))
      && (!filter.keyword || `${row.executionNo} ${row.dispatchNos} ${row.caseNos} ${row.names} ${row.drivers}`.toLowerCase().includes(filter.keyword.toLowerCase()))
  ));
  const overtimeFormDriverPersonId = canManageDriverRecords ? driverOvertimeForm.driverPersonId : String(authUser?.personId || '');
  const overtimeEligibleExecutions = completedTrips.filter((execution) => (execution.legs || []).some((leg) =>
    String(leg.scheduledStartTime || '').slice(0, 10) === driverOvertimeForm.workDate
      && (!overtimeFormDriverPersonId || Number(leg.driverPersonId) === Number(overtimeFormDriverPersonId))));
  const selectedOvertimeExecution = overtimeEligibleExecutions.find((execution) => String(execution.id) === driverOvertimeForm.executionId);
  const selectedOvertimeDispatchChoices = getExecutionDispatchChoices(selectedOvertimeExecution, overtimeFormDriverPersonId, driverOvertimeForm.workDate);
  const reportLabels = { executionNo:'執行單號',dispatchNos:'派車單號',unitNames:'單位',date:'用車日期',tripTime:'起訖時間',startTime:'起始時間',category:'類別',caseNos:'案號',names:'住民',clinic:'醫療院所',reason:'事由',route:'地點',location:'地點',destinationChangeReason:'地點異動原因',coPassenger1:'共乘1',coPassenger2:'共乘2',drivers:'駕駛',plates:'車號',mileage:'里程數',fee:'交通費',fuel:'加油數',paperOvertime:'加班時數',hours:'加班時數',overtimeTimeRange:'加班起訖時間',dispatch1No:'派車單1',dispatch1CaseNos:'案號',dispatch1Names:'住民',dispatch1Clinic:'醫療院所',dispatch1Reason:'事由',dispatch1Location:'地點',dispatch1Fee:'交通費',dispatch2No:'派車單2',dispatch2CaseNos:'案號',dispatch2Names:'住民',dispatch2Clinic:'醫療院所',dispatch2Reason:'事由',dispatch2Location:'地點',dispatch2Fee:'交通費'};
  const reportColumns = Object.fromEntries(Object.entries({
    execution:['dispatchNos','unitNames','date','tripTime','category','names','clinic','reason','location','coPassenger1','coPassenger2','drivers','plates','mileage','fee','fuel','paperOvertime'],
    traffic:['dispatchNos','unitNames','date','tripTime','category','caseNos','names','clinic','coPassenger1','coPassenger2','fee'],
    overtime:['dispatchNos','unitNames','date','tripTime','category','caseNos','names','clinic','reason','location','drivers','hours','overtimeTimeRange'],
    driver:['executionNo','drivers','date','tripTime','dispatch1No','dispatch1CaseNos','dispatch1Names','dispatch1Clinic','dispatch1Reason','dispatch1Location','dispatch1Fee','dispatch2No','dispatch2CaseNos','dispatch2Names','dispatch2Clinic','dispatch2Reason','dispatch2Location','dispatch2Fee','mileage','paperOvertime'],
  }).map(([name,keys])=>[name,keys.map((key)=>({header:reportLabels[key],key}))]));
  const reportSections = [
    { key: 'execution', title: '派車單執行總表', rows: reportRowsFor('execution'), columns: reportColumns.execution, summaryKeys: ['executionNo', 'unitNames', 'date', 'names', 'drivers', 'plates', 'mileage'], description: '查看已完成派車的執行資料。' },
    { key: 'traffic', title: '交通費清冊', rows: reportRowsFor('traffic').filter((row) => row.trafficEligible !== false && (row.hasTrafficFee || row.fee > 0)), columns: reportColumns.traffic, summaryKeys: ['executionNo', 'unitNames', 'date', 'names'], description: '查看派車交通費資料。' },
    { key: 'overtime', title: '加班費清單', rows: getOvertimeReportRows(reportFilters.overtime), columns: reportColumns.overtime, summaryKeys: ['dispatchNos', 'unitNames', 'date', 'names', 'drivers'], description: '僅列入已核准的加班資料。' },
    { key: 'driver', title: '駕駛執行清冊', rows: driverReportRowsFor(), columns: reportColumns.driver, summaryKeys: reportColumns.driver.map((column) => column.key), description: '同一執行單合併一列，依紙本列出關聯派車單。' },
  ];
  const noReportFilters = { startDate: '', endDate: '', unitId: 'all', keyword: '' };
  const workbookRows = {
    execution: reportRowsFor('execution', noReportFilters),
    traffic: reportRowsFor('traffic', noReportFilters).filter((row) => row.trafficEligible !== false && (row.hasTrafficFee || row.fee > 0)),
    overtime: getOvertimeReportRows(noReportFilters),
    driver: driverReportRowsFor(noReportFilters),
  };
  const reportWorkbookSections = reportSections.map((section) => ({
    ...section,
    rows: filterReportRowsByDateRange(workbookRows[section.key], reportWorkbookDateRange),
  }));
  const currentDate = formatRocDate(getTaipeiDocumentDateTime(new Date()).date);
  if (['/book', '/booking'].includes(window.location.pathname)) return <PublicBookingForm />;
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
          <p className="auth-footnote"><a href="/booking">單位預約填寫表單（分享網址：/booking）</a></p>
          <p className="auth-footnote">如尚未建立管理者帳號，請由系統主機執行初始設定。</p>
        </section>
      </main>
    );
  }
  const renderPendingDispatchTable = (items) => (
    <div className="table-responsive pending-dispatch-table-wrap">
      <table className="data-table full-table pending-dispatch-table">
        <thead><tr><th>{"\u6d3e\u8eca\u55ae\u865f"}</th><th>{"\u7533\u8acb\u4eba"}</th><th>{"\u55ae\u4f4d"}</th><th>{"\u9810\u8a08\u7528\u8eca\u6642\u9593"}</th><th>{"\u985e\u5225"}</th><th>{"\u5730\u9ede"}</th><th>{"\u4f4f\u6c11\uff0f\u4e8b\u7531"}</th><th>{"\u8eab\u5206"}</th><th>{"\u72c0\u614b"}</th><th>{"\u64cd\u4f5c"}</th></tr></thead>
        <tbody>{items.map((request) => {
          const start = getTaipeiDocumentDateTime(request.startTime || request.start_time);
          const end = getTaipeiDocumentDateTime(request.endTime || request.end_time);
          const categoryKey = request.requestCategory || request.request_category;
          const isOfficialBusiness = categoryKey === 'official_business';
          const residentOrReason = isOfficialBusiness
            ? '詳細完整內容'
            : getRequestBusinessReason(request) || request.residentName || request.resident_name || '—';
          const isExpanded = assigningRequestId === request.id;
          return <tr key={request.id}>
            <td><strong className="primary-cell">{request.requestNo || '\u2014'}</strong></td>
            <td>{request.requester_name || request.created_by_name || request.requesterName || '\u2014'}</td>
            <td>{request.unit_name || request.unitName || '\u2014'}</td>
            <td className="request-use-time"><strong>{formatRocDate(start.date)}</strong><span>{start.time || '\u2014'}{end.time ? `\u2013${end.time}` : ''}</span></td>
            <td>{getRequestCategoryLabel(request) || '\u2014'}</td>
            <td>{request.destination || '\u2014'}</td>
            <td className="request-resident-reason">{residentOrReason}</td>
            <td>{({ public: '\u516c\u8cbb', private: '\u81ea\u8cbb' })[request.paymentType || request.payment_type] || '\u2014'}</td>
            <td><StatusBadge status="pending_assignment" /></td>
            <td><div className="dispatch-inline-actions pending-dispatch-actions">
              <button className="trip-action-button" type="button" onClick={() => { setSelectedRequestDetail({ ...request, assignedVehicleType: getRequestAssignedVehicleType(request) }); }}><List size={14} />{'\u5b8c\u6574\u5167\u5bb9'}</button>
              <button className="trip-action-button primary-pending-action" type="button" onClick={() => { isExpanded ? setAssigningRequestId(null) : openDispatchForm(request); }}><Truck size={14} />{isExpanded ? '\u53d6\u6d88' : '\u5b89\u6392\u6d3e\u8eca'}</button>
              {canEditDestination && <button className="trip-action-button" type="button" onClick={() => openRequestDateChange(request)}><CalendarDays size={14} />更改日期</button>}
              {canOperateFleet && <button className="trip-action-button return-action" type="button" title={'\u4f5c\u5ee2\u6d3e\u8eca\u55ae'} onClick={() => { const reason = window.prompt('\u8acb\u8f38\u5165\u4f5c\u5ee2\u539f\u56e0'); if (reason?.trim()) requestAction(request, 'void', { reason }); }}><X size={14} />{'\u4f5c\u5ee2'}</button>}
            </div></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  );
  const renderPendingDispatchRequest = (request) => {
                      const isExpanded = assigningRequestId === request.id;
                      const isSelfDrive = request.bookingType === 'self_drive';
                      const requestedVehicleType = request.requestedVehicleType || request.requested_vehicle_type;
                      const requestVehicles = requestedVehicleType ? availableVehicles.filter((vehicle) => vehicle.vehicle_type === requestedVehicleType) : availableVehicles;
                      return (
                        <article className="dispatch-request-item" key={request.id}>
                          <div className="dispatch-request-summary">
                            <div className="dispatch-request-info">
                              <div className="pending-queue-fields">
                                <div><span>派車單號</span><strong>{request.requestNo || '—'}</strong></div>
                                <div><span>單位</span><strong>{request.unit_name || request.unitName || '未提供單位'}</strong></div>
                                <div><span>申請人</span><strong>{request.created_by_name || '未提供申請人'}</strong></div>
                                <div><span>類別</span><strong>{getRequestCategoryLabel(request) || '未提供類別'}</strong></div>
                                <div><span>車種</span><strong>{requestedVehicleType || '未指定車種'}</strong></div>
                                {isSelfDrive && <div><span>自駕駕駛</span><strong>{request.selfDriveDriverName || request.self_drive_driver_name || request.created_by_name || '未提供'}</strong></div>}
                                {(request.residentName || request.resident_name) && <div><span>住民</span><strong>{request.residentName || request.resident_name}</strong></div>}
                                {(request.medicalInstitutionName || request.medical_institution_name) && <div><span>醫療院所</span><strong>{request.medicalInstitutionName || request.medical_institution_name}</strong></div>}
                                {(request.paymentType || request.payment_type) && <div><span>費用類別</span><strong>{({ public: '公費', private: '自費' })[request.paymentType || request.payment_type] || request.paymentType || request.payment_type}</strong></div>}
                                {(request.hasInfectiousDisease || request.has_infectious_disease) && <div><span>傳染病</span><strong>是</strong></div>}
                              </div>
                            </div>
                            <div className="dispatch-request-route pending-queue-route"><div><span>目的地</span><strong>{request.destination || '未提供目的地'}</strong></div><div><span>用車時間</span><strong>{formatTaipeiInterval(request.startTime, request.endTime)}</strong></div></div><StatusBadge status="pending_assignment" />
                            <div className="dispatch-request-actions">
                              <button className="primary-action" type="button" onClick={() => isExpanded ? setAssigningRequestId(null) : openDispatchForm(request)}>
                                {isExpanded ? <X size={15} /> : <Truck size={15} />}{isExpanded ? '取消' : '安排派車'}
                              </button>
                              {canEditDestination && <button className="trip-action-button" type="button" onClick={() => openRequestDateChange(request)}><CalendarDays size={14} />更改日期</button>}
                              {canOperateFleet && <button className="trip-action-button return-action" type="button" title={'\u4f5c\u5ee2\u6d3e\u8eca\u55ae'} onClick={() => { const reason = window.prompt('\u8acb\u8f38\u5165\u4f5c\u5ee2\u539f\u56e0'); if (reason?.trim()) requestAction(request, 'void', { reason }); }}><X size={14} />{'\u4f5c\u5ee2'}</button>}
                            </div>
                          </div>
                          {isExpanded && (
                            <form className="dispatch-assignment-form" onSubmit={(event) => submitDispatch(event, request)}>
                              {dispatchError && <div className="form-error" role="alert"><CircleAlert size={16} />{dispatchError}</div>}
                              {(!requestVehicles.length || (!isSelfDrive && !activePersons.length)) && (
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
                                    <select className="form-select" value={dispatchForm.driverPersonId} onChange={(event) => setDispatchForm((current) => ({ ...current, driverPersonId: event.target.value }))} required disabled={!activePersons.length}>
                                      <option value="">請選擇駕駛</option>
                                      {activePersons.map((driver) => <option key={driver.id} value={driver.id}>{driver.driver_source === 'vendor' || driver.driverSource === 'vendor' ? '廠方人員' : driver.name}</option>)}
                                    </select>
                                  </label>
                                )}
                                <label className="form-field">
                                  <span className="field-label">預計出車 <b>*</b></span>
                                  <DateTimeSelect value={dispatchForm.scheduledStartTime} onChange={(scheduledStartTime) => setDispatchForm((current) => ({ ...current, scheduledStartTime, scheduledEndTime: current.scheduledEndTime && current.scheduledEndTime < scheduledStartTime ? '' : current.scheduledEndTime }))} />
                                </label>
                                <label className="form-field">
                                  <span className="field-label">預計還車 <b>*</b></span>
                                  <DateTimeSelect value={dispatchForm.scheduledEndTime} onChange={(scheduledEndTime) => setDispatchForm((current) => ({ ...current, scheduledEndTime }))} />
                                </label>
                                <label className="form-field dispatch-notes-field">
                                  <span className="field-label">調度備註</span>
                                  <input className="form-control" value={dispatchForm.notes} onChange={(event) => setDispatchForm((current) => ({ ...current, notes: event.target.value }))} placeholder="選填" maxLength="500" />
                                </label>
                              </div>
                              <div className="dispatch-form-footer">
                                <button className="primary-action" type="submit" disabled={savingDispatch || !requestVehicles.length || (!isSelfDrive && !activePersons.length)}>
                                  <Check size={15} />{savingDispatch ? '派車中…' : '確認派車'}
                                </button>
                              </div>
                            </form>
                          )}
                        </article>
                      );
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#overview" onClick={() => setActivePage('overview')}>
          <img className="brand-logo" src="/logo.png" alt="彰化老人養護中心" />
          <span className="brand-system-name">CNHCAR SYSTEM</span>
        </a>
        <div className="sidebar-label">工作區</div>
        <nav className="main-nav" aria-label="主要導覽">
          {visibleNavigation.map(({ id, label, icon: Icon }) => (
            <button
              className={`nav-item ${activePage === id ? 'is-active' : ''}`}
              key={id}
              onClick={() => { setActivePage(id); setSearch(''); setSelectedTripRecord(null); if (id === 'reports') setSelectedReportKey(''); }}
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
            <CurrentDateTime />
            <button className="icon-button" type="button" title="重新整理資料" aria-label="重新整理資料" onClick={() => loadData({ quiet: true })} disabled={refreshing}>
              <RefreshCw size={17} className={refreshing ? 'is-spinning' : ''} />
            </button>
            <SessionTimeout session={sessionInfo} onSessionChange={setSessionInfo} onExpired={logout} />
            <span className="signed-in-user">{authUser.personName || authUser.username}</span>
            <button className="master-action-button topbar-password-button" type="button" title="更改密碼" aria-label="更改密碼" onClick={() => { setPasswordChangeForm({ currentPassword: '', newPassword: '', confirmPassword: '' }); setPasswordChangeMessage({ error: '', success: '' }); setPasswordChangeOpen(true); }}><KeyRound size={14} /><span>更改密碼</span></button>
            <button className="topbar-logout-button" type="button" onClick={logout}><LogOut size={15} /><span>登出</span></button>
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
                        ? '維護常用醫療院所與接送日照的固定行程設定。'
                    : '檢視並追蹤公務車預約派遣流程。'}
              </p>
            </div>
            {activePage !== 'overview' && (
              <div className="heading-actions">
                {activePage === 'trips' && (
                  <button className="icon-button print-action" type="button" title="列印行駛紀錄表" aria-label="列印行駛紀錄表" onClick={() => {
                    window.print();
                  }}>
                    <Printer size={17} />
                  </button>
                )}
                {activePage !== "requests" && <label className="search-box">
                  <Search size={17} />
                  {activePage !== 'requests' && <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={activePage === 'master-data' ? '搜尋單位、人員或車輛' : activePage === 'master-data-2' ? '搜尋醫療院所' : activePage === 'dispatch-history' ? '搜尋派車單號、異動或操作人員' : '搜尋派車單號、單位或車輛'} />}
                </label>}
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
          {dailyItineraryWarning && <div className="form-notice" role="status">{dailyItineraryWarning}</div>}
          {activePage === 'overview' && (
            <>
              <section className="metric-grid" aria-label="車隊摘要">
                <Metric label="全部派車單" value={loading ? '—' : dashboard?.requestSummary?.total ?? requests.length} note="累計派車單" icon={CalendarDays} tone="tone-coral" />
                <Metric label="待處理派車單" value={loading ? '—' : waitingRequests.length} note="等待調度安排" icon={Clock3} tone="tone-yellow" trend={waitingRequests.length ? '需要留意' : ''} />
                <Metric label="執行中派車" value={loading ? '—' : activeTrips.length} note="已派車或行程中" icon={Truck} tone="tone-green" />
                <Metric label="車隊總數" value={loading ? '—' : dashboard?.totalVehicles ?? 0} note="今日車隊點名 · 點擊查看車輛狀態" icon={CarFront} tone="tone-blue" onClick={() => setFleetExpanded((current) => !current)} expanded={fleetExpanded}>
                  {fleetExpanded && <span className="fleet-card-breakdown" aria-label="車隊車輛狀態">
                    <span><i className="fleet-status-dot fleet-status-in-use" aria-hidden="true" />派遣中 {dashboard?.inUseVehicles ?? 0}</span>
                    <span><i className="fleet-status-dot fleet-status-available" aria-hidden="true" />可用 {dashboard?.availableVehicles ?? 0}</span>
                    <span><i className="fleet-status-dot fleet-status-maintenance" aria-hidden="true" />維修 {dashboard?.maintenanceVehicles ?? 0}</span>
                    <span><i className="fleet-status-dot fleet-status-disabled" aria-hidden="true" />停用 {dashboard?.disabledVehicles ?? 0}</span>
                  </span>}
                </Metric>
            </section>
              <section className="overview-grid">
                <div className="content-panel request-panel overview-pending-panel">
                  <div className="panel-heading">
                    <div><p className="panel-kicker">DISPATCH ORDER QUEUE</p><h2>待處理派車單</h2></div>
                    <button className="text-action" type="button" onClick={() => setActivePage('requests')}>查看全部 <ArrowUpRight size={15} /></button>
                  </div>
                  {loading ? <div className="loading-lines"><span /><span /><span /></div> : waitingRequests.length ? (
                    <div className="table-responsive">
                      <table className="data-table full-table overview-pending-table">
                        <thead><tr><th>派車單號</th><th>申請人</th><th>單位</th><th>預計用車時間</th><th>地點</th><th>狀態</th></tr></thead>
                        <tbody>{waitingRequests.slice(0, 5).map((request) => (
                          <tr key={request.id}>
                            <td><strong className="primary-cell">{request.requestNo || '—'}</strong></td>
                            <td>{request.requester_name || request.created_by_name || request.requesterName || '—'}</td>
                            <td>{request.unit_name || request.unitName || '—'}</td>
                            <td className="request-use-time">
                              <strong>{formatRocDate(getTaipeiDocumentDateTime(request.startTime || request.start_time).date)}</strong>
                              <span>{getTaipeiDocumentDateTime(request.startTime || request.start_time).time || '—'}–{getTaipeiDocumentDateTime(request.endTime || request.end_time).time || '—'}</span>
                            </td>
                            <td className="route-cell">{request.destination || '—'}</td>
                            <td><StatusBadge status={request.status} /></td>
                          </tr>
                        ))}</tbody>
                      </table>
                    </div>
                  ) : <EmptyState title="目前沒有待處理預約" message="新的用車需求會出現在這裡。" />}
                </div>
              </section>
              <section className="content-panel dispatch-panel">
                <div className="panel-heading">
                  <div><p className="panel-kicker">DISPATCH PLAN</p><h2>近期派車</h2></div>
                  <button className="text-action" type="button" onClick={() => setActivePage('dispatches')}>查看派車 <ArrowUpRight size={15} /></button>
                </div>
                {loading ? <div className="loading-lines"><span /><span /></div> : activeTrips.length ? (
                  <div className="table-responsive"><table className="data-table full-table overview-dispatch-table">
                    <thead><tr><th>{'\u6d3e\u8eca\u55ae'}</th><th>{'\u4f4f\u6c11\uff0f\u4e8b\u7531'}</th><th>{'\u8eca\u865f'}</th><th>{'\u99d5\u99db'}</th><th>{'\u9810\u8a08\u7528\u8eca\u6642\u6bb5'}</th><th>{'\u5730\u9ede'}</th><th>{'\u72c0\u614b'}</th></tr></thead>
                    <tbody>{activeTrips.slice(0, 4).map((dispatch) => {
                      const request = requestsById.get(Number(dispatch.requestId));
                      const schedule = dispatch.legs?.find((leg) => leg.legType === 'outbound') || dispatch.legs?.[0];
                      const residentOrReason = request?.residentName || request?.resident_name || getRequestBusinessReason(request) || '\u2014';
                      const start = dispatch.scheduledStartTime || schedule?.scheduledStartTime;
                      const end = dispatch.scheduledEndTime || schedule?.scheduledEndTime;
                      const destination = schedule?.destination || request?.destination || '\u2014';
                      return <tr key={dispatch.id}>
                        <td><strong className="primary-cell">{dispatch.request_no || `\u6d3e\u8eca\u55ae #${dispatch.id}`}</strong></td>
                        <td>{residentOrReason}</td>
                        <td>{dispatch.plate_no || '\u8eca\u8f1b\u5f85\u78ba\u8a8d'}</td>
                        <td>{dispatch.driver_name || '\u99d5\u99db\u5f85\u78ba\u8a8d'}</td>
                        <td className="request-use-time">
                          <strong>{start ? calendarDateLabel(start, { year: 'numeric' }) : '\u2014'}</strong>
                          <span>{start ? calendarTimeLabel(start) : '\u2014'}–{end ? calendarTimeLabel(end) : '\u2014'}</span>
                        </td>
                        <td>{destination}</td>
                        <td><StatusBadge status={dispatch.tripStatus || dispatch.dispatchStatus} /></td>
                      </tr>;
                    })}</tbody>
                  </table></div>
                ) : <EmptyState title="目前沒有進行中的派車" message="派車完成後，行程會顯示在這裡。" />}
              </section>
            </>
          )}
          {activePage === 'master-data' && canManageMasterData && masterDataSection === 'overview' && (
            <div className="master-data-entry-grid">
              <button className="master-data-entry-card" type="button" onClick={() => setMasterDataSection('organization')}>
                <span className="master-data-entry-icon"><Building2 size={28} /></span>
                <strong>組織與車輛資料</strong>
                <span>管理單位、人員與車輛資料。</span>
                <small>進入資料管理 <ChevronRight size={17} /></small>
              </button>
              <button className="master-data-entry-card" type="button" onClick={() => setActivePage('master-accounts')}>
                <span className="master-data-entry-icon"><UserRound size={28} /></span>
                <strong>帳號與角色</strong>
                <span>管理系統帳號、角色與權限。</span>
                <small>進入帳號管理 <ChevronRight size={17} /></small>
              </button>
            </div>
          )}
          {((activePage === 'master-data' && masterDataSection !== 'overview') || activePage === 'master-accounts') && canManageMasterData && (
            <>
            {activePage === 'master-data' && masterDataSection !== 'overview' && <button className="master-data-2-back" type="button" onClick={() => setMasterDataSection('overview')}><ChevronLeft size={16} />返回基礎資料設定1</button>}
            {activePage === 'master-accounts' && <button className="master-data-2-back" type="button" onClick={() => setActivePage('master-data')}><ChevronLeft size={16} />返回基礎資料設定1</button>}
            {entityMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{entityMessage.error}</div>}
            {entityMessage.success && <div className="success-bar" role="status"><Check size={16} />{entityMessage.success}</div>}
            <div className="master-data-grid">
              {activePage === 'master-data' && masterDataSection !== 'overview' && <>
              <section className="content-panel master-panel">
                <div className="panel-heading"><div><p className="panel-kicker">UNITS</p><h2>單位資料 <span className="heading-count">{filteredUnits.length}</span></h2></div><span className="panel-icon"><Building2 size={18} /></span></div>
                <form className="master-form" onSubmit={submitUnit}>
                  <label className="form-field"><span className="field-label">單位名稱 <b>*</b></span><input className="form-control" value={unitForm.name} onChange={(event) => { setUnitForm({ name: event.target.value }); setUnitMessage({ error: '', success: '' }); }} maxLength="100" required /></label>
                  {unitMessage.error && <div className="form-error" role="alert">{unitMessage.error}</div>}{unitMessage.success && <div className="success-bar" role="status">{unitMessage.success}</div>}
                  <button className="primary-action" type="submit" disabled={savingUnit}><Plus size={15} />{savingUnit ? '儲存中…' : '新增單位'}</button>
                </form>
                <div className="master-table-wrap">{filteredUnits.length > 2 && <button className="master-more-button" type="button" onClick={() => openMasterListDetail('units')}>更多（{filteredUnits.length}）</button>}{filteredUnits.length ? <div className="table-responsive"><table className="data-table full-table"><thead><tr><th>單位名稱</th><th>狀態</th><th>操作</th></tr></thead><tbody>{filteredUnits.slice(0, 2).map((unit) => <tr key={unit.id}><td><strong className="primary-cell">{unit.name}</strong></td><td><StatusBadge status={unit.status === 'active' ? 'available' : 'disabled'} /></td><td className="master-actions"><button className="master-action-button" type="button" aria-label={`編輯單位 ${unit.name}`} onClick={() => openEntityEditor('unit', unit)}><Pencil size={14} /><span>{'\u7de8\u8f2f'}</span></button><button className="master-action-button" type="button" aria-label={`${unit.status === 'disabled' ? '啟用' : '停用'} 單位 ${unit.name}`} onClick={() => toggleEntityStatus('unit', unit)}><Power size={14} /><span>{unit.status === 'disabled' ? '\u555f\u7528' : '\u505c\u7528'}</span></button></td></tr>)}</tbody></table></div> : <EmptyState title={search ? '找不到符合的單位' : '尚無單位'} message="新增單位後會顯示在這裡。" />}</div>
              </section>
              <section className="content-panel master-panel">
                <div className="panel-heading"><div><p className="panel-kicker">PEOPLE</p><h2>人員資料 <span className="heading-count">{filteredPersons.length}</span></h2></div><span className="panel-icon"><UserRound size={18} /></span></div>
                <form className="master-form" onSubmit={submitPerson}>
                  <label className="form-field"><span className="field-label">姓名 <b>*</b></span><input className="form-control" value={personForm.driverSource === 'vendor' ? '廠方人員' : personForm.name} disabled={personForm.driverSource === 'vendor'} onChange={(event) => { setPersonForm((current) => ({ ...current, name: event.target.value })); setPersonMessage({ error: '', success: '' }); }} maxLength="80" required /></label>
                  <label className="form-field"><span className="field-label">駕駛來源 <b>*</b></span><select className="form-select" value={personForm.driverSource} onChange={(event) => setPersonForm((current) => ({ ...current, driverSource: event.target.value, name: event.target.value === 'vendor' ? '廠方人員' : '' }))} required><option value="internal">內部</option><option value="vendor">廠方人員</option></select></label>
                  {personMessage.error && <div className="form-error" role="alert">{personMessage.error}</div>}{personMessage.success && <div className="success-bar" role="status">{personMessage.success}</div>}
                  <button className="primary-action" type="submit" disabled={savingPerson}><Plus size={15} />{savingPerson ? '儲存中…' : '新增人員'}</button>
                </form>
                <div className="master-table-wrap">{filteredPersons.length > 2 && <button className="master-more-button" type="button" onClick={() => openMasterListDetail('persons')}>更多（{filteredPersons.length}）</button>}{filteredPersons.length ? <div className="table-responsive"><table className="data-table full-table"><thead><tr><th>姓名</th><th>狀態</th><th>操作</th></tr></thead><tbody>{filteredPersons.slice(0, 2).map((person) => <tr key={person.id}><td><strong className="primary-cell">{person.name}</strong></td><td><StatusBadge status={person.status === 'active' ? 'available' : 'disabled'} /></td><td className="master-actions"><button className="master-action-button" type="button" aria-label={`編輯人員 ${person.name}`} onClick={() => openEntityEditor('person', person)}><Pencil size={14} /><span>{'\u7de8\u8f2f'}</span></button><button className="master-action-button" type="button" aria-label={`${person.status === 'disabled' ? '啟用' : '停用'} 人員 ${person.name}`} onClick={() => toggleEntityStatus('person', person)}><Power size={14} /><span>{person.status === 'disabled' ? '\u555f\u7528' : '\u505c\u7528'}</span></button></td></tr>)}</tbody></table></div> : <EmptyState title={search ? '找不到符合的人員' : '尚無人員'} message="新增人員後會顯示在這裡。" />}</div>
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
                  <label className="form-field">
                    <span className="field-label">車輛狀態</span>
                    <select className="form-select" value={vehicleForm.status} onChange={(event) => setVehicleForm((current) => ({ ...current, status: event.target.value }))}>
                      {vehicleStatusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                  {vehicleMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{vehicleMessage.error}</div>}
                  {vehicleMessage.success && <div className="success-bar" role="status"><Check size={16} />{vehicleMessage.success}</div>}
                  <button className="primary-action" type="submit" disabled={savingVehicle}><Plus size={15} />{savingVehicle ? '\u5132\u5b58\u4e2d\u2026' : '\u65b0\u589e\u8eca\u8f1b'}</button>
                </form>
                {vehicles.some((vehicle) => !vehicleTypeOptions.includes(vehicle.vehicle_type)) && <div className="form-notice">有既有車輛尚未分類到新車種，請逐筆編輯車輛並選擇七種車種之一。</div>}
                <div className="master-table-wrap">
                  {filteredVehicles.length > 2 && <button className="master-more-button" type="button" onClick={() => openMasterListDetail('vehicles')}>更多（{filteredVehicles.length}）</button>}
                  {filteredVehicles.length ? (
                    <div className="table-responsive"><table className="data-table full-table">
                      <thead><tr><th>{'\u8eca\u724c\u865f\u78bc'}</th><th>{'\u8eca\u7a2e'}</th><th>{'\u5ea7\u4f4d\u6578'}</th><th>{'\u72c0\u614b'}</th><th>{'\u64cd\u4f5c'}</th></tr></thead>
                      <tbody>{filteredVehicles.slice(0, 2).map((vehicle) => <tr key={vehicle.id}>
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
              </>}
              {activePage === 'master-accounts' && isAdmin && <section className="content-panel master-panel account-panel">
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
                    <span className="field-label">初始密碼（至少 8 個字元） <b>*</b></span>
                    <input className="form-control" type="password" autoComplete="new-password" value={accountForm.password} onChange={(event) => setAccountForm((current) => ({ ...current, password: event.target.value }))} minLength="8" maxLength="128" required />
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
                        {filteredAccounts.slice(0, 2).map((account) => (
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
                    {filteredAccounts.length > 2 && <button className="master-more-button" type="button" onClick={() => openMasterListDetail('accounts')}>更多（{filteredAccounts.length}）</button>}
                  </div>
                </div>
              </section>}
            </div>
            </>
          )}
          {activePage === 'master-data-2' && canManageMasterData && (
            <>
              {masterData2Section === 'overview' && <div className="master-data-2-grid">
                <button className="master-data-2-card" type="button" onClick={() => setMasterData2Section('institutions')}>
                  <span className="master-data-2-icon"><Building2 size={22} /></span>
                  <span className="master-data-2-copy"><strong>常用醫療院所</strong><span>管理申請單可選用的醫療院所資料。</span></span>
                  <span className="master-data-2-meta">{filteredInstitutions.length} 筆資料 <ChevronRight size={16} /></span>
                </button>
                <button className="master-data-2-card" type="button" onClick={() => setMasterData2Section('daily-itinerary')}>
                  <span className="master-data-2-icon"><CalendarDays size={22} /></span>
                  <span className="master-data-2-copy"><strong>每日固定行程</strong><span>設定接送日照的時間、車號與駕駛。</span></span>
                  <span className="master-data-2-meta">進入設定 <ChevronRight size={16} /></span>
                </button>
              </div>}
              {masterData2Section === 'institutions' && <>
                <button className="master-data-2-back" type="button" onClick={() => setMasterData2Section('overview')}><ChevronLeft size={16} />返回基礎資料設定2</button>
                {institutionMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{institutionMessage.error}</div>}
                {institutionMessage.success && <div className="success-bar" role="status"><Check size={16} />{institutionMessage.success}</div>}
                <section className="content-panel master-panel">
                  <div className="panel-heading"><div><p className="panel-kicker">MEDICAL INSTITUTIONS</p><h2>常用醫療院所 <span className="heading-count">{filteredInstitutions.length}</span></h2></div><span className="panel-icon"><Building2 size={18} /></span></div>
                  <form className="master-form" onSubmit={submitInstitution}>
                    <label className="form-field"><span className="field-label">院所名稱 <b>*</b></span><input className="form-control" value={institutionForm.name} onChange={(event) => { setInstitutionForm({ name: event.target.value }); setInstitutionMessage({ error: '', success: '' }); }} maxLength="120" required /></label>
                    <button className="primary-action" type="submit" disabled={savingInstitution}><Plus size={15} />{savingInstitution ? '儲存中…' : '新增醫療院所'}</button>
                  </form>
                  <div className="master-table-wrap">{filteredInstitutions.length > 2 && <button className="master-more-button" type="button" onClick={() => openMasterListDetail('institutions')}>更多（{filteredInstitutions.length}）</button>}{filteredInstitutions.length ? <div className="table-responsive"><table className="data-table full-table"><thead><tr><th>院所名稱</th><th>狀態</th><th>操作</th></tr></thead><tbody>{filteredInstitutions.slice(0, 2).map((institution) => <tr key={institution.id}><td><strong className="primary-cell">{institution.name}</strong></td><td><StatusBadge status={institution.status === 'active' ? 'available' : 'disabled'} /></td><td className="master-actions"><button className="master-action-button" type="button" aria-label={`編輯醫療院所 ${institution.name}`} onClick={() => openEntityEditor('medical-institution', institution)}><Pencil size={14} /><span>編輯</span></button><button className="master-action-button" type="button" aria-label={`${institution.status === 'disabled' ? '啟用' : '停用'}醫療院所 ${institution.name}`} onClick={() => toggleInstitutionStatus(institution)}><Power size={14} /><span>{institution.status === 'disabled' ? '啟用' : '停用'}</span></button></td></tr>)}</tbody></table></div> : <EmptyState title={search ? '找不到醫療院所' : '尚無醫療院所'} message="新增院所後，申請人即可在 BOOK 表單中選取。" />}</div>
                </section>
              </>}
              {masterData2Section === 'daily-itinerary' && <DailyItinerarySettings vehicles={vehicles} drivers={activePersons} onSaved={() => loadData({ quiet: true })} onBack={() => setMasterData2Section('overview')} />}
            </>
          )}
          {activePage === 'system-admin' && isAdmin && (
            <>
            <div className="master-data-2-grid system-admin-entry-grid">
              <button className="master-data-2-card" type="button" onClick={() => setActivePage('system-backup')}>
                <span className="master-data-2-icon"><Archive size={22} /></span>
                <span className="master-data-2-copy"><strong>資料庫備份與還原</strong><span>建立、上傳、下載及還原資料庫備份。</span></span>
                <span className="master-data-2-meta">進入功能 <ChevronRight size={16} /></span>
              </button>
              <button className="master-data-2-card" type="button" onClick={() => setActivePage('system-backup-list')}>
                <span className="master-data-2-icon"><List size={22} /></span>
                <span className="master-data-2-copy"><strong>資料庫備份清單</strong><span>下載、刪除並分頁瀏覽資料庫備份。</span></span>
                <span className="master-data-2-meta">查看清單 <ChevronRight size={16} /></span>
              </button>
              <button className="master-data-2-card" type="button" onClick={() => setActivePage('system-reset')}>
                <span className="master-data-2-icon"><Database size={22} /></span>
                <span className="master-data-2-copy"><strong>重置測試資料</strong><span>慎用：清除測試產生的營運與業務紀錄。</span></span>
                <span className="master-data-2-meta">進入重置 <ChevronRight size={16} /></span>
              </button>
            </div>
            </>
          )}
          {activePage === 'system-reset' && isAdmin && (
            <section className="content-panel booking-panel reset-data-panel">
              <button className="master-data-2-back" type="button" onClick={() => setActivePage('system-admin')}><ChevronLeft size={16} />返回系統管理</button>
              <div className="panel-heading">
                <div>
                  <p className="panel-kicker">SYSTEM ADMINISTRATION</p>
                  <h2>重置測試資料</h2>
                  <p>清除測試產生的業務與車輛營運紀錄，讓派車及執行單號重新開始。</p>
                </div>
                <span className="panel-icon"><Database size={18} /></span>
              </div>
              <div className="form-notice" role="note">
                <strong>⚠️ 慎用警語</strong>
                <p>此操作會清除測試資料且無法復原；正式營運資料請勿執行。</p>
                <strong>將會清除</strong>
                <p>派車單、派車安排、執行單與行駛紀錄、駕駛請假及加班、通知、異動歷程、車輛維修／里程／事故紀錄，以及單號計數。</p>
                <strong>會保留</strong>
                <p>單位、人員、車輛、醫療院所、帳號、角色及目前登入工作階段。</p>
                <p>重置完成後不會保留異動歷程或重置操作紀錄。</p>
              </div>
              {resetMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{resetMessage.error}</div>}
              {resetMessage.success && <div className="success-bar" role="status"><Check size={16} />{resetMessage.success}</div>}
              <form className="master-form reset-data-form" onSubmit={resetTestData}>
                <label className="form-field">
                  <span className="field-label">輸入「重置測試資料」以確認</span>
                  <input className="form-control" value={resetConfirmation} onChange={(event) => setResetConfirmation(event.target.value)} autoComplete="off" spellCheck="false" required />
                </label>
                <button className="primary-action reset-data-button" type="submit" disabled={resettingData || resetConfirmation !== '重置測試資料'}>
                  <Database size={16} />{resettingData ? '正在重置…' : '重置測試資料'}
                </button>
              </form>
            </section>
          )}
          {activePage === 'system-backup' && isAdmin && <SystemAdminBackups />}
          {activePage === 'system-backup-list' && isAdmin && <SystemAdminBackups section="list" />}
          {activePage === 'driver-leave' && (
            <section className="content-panel booking-panel">
              <div className="panel-heading"><div><p className="panel-kicker">DRIVER LEAVE</p><h2>駕駛請假</h2><p>每筆請假只登錄一天；時數於核准後扣除特休或補休餘額。</p></div></div>
              <div className="page-entry-tabs" role="tablist" aria-label="駕駛請假功能">
                <button type="button" className={driverLeaveSection === 'apply' ? 'is-active' : ''} aria-selected={driverLeaveSection === 'apply'} onClick={() => setDriverLeaveSection('apply')}>申請請假</button>
                <button type="button" className={driverLeaveSection === 'list' ? 'is-active' : ''} aria-selected={driverLeaveSection === 'list'} onClick={() => setDriverLeaveSection('list')}>請假清單</button>
              </div>
              {driverLeaveSection === 'apply' && <form className="booking-form" onSubmit={submitDriverLeave}><div className="form-grid">
                {canManageDriverRecords && <label className="form-field"><span className="field-label">姓名 <b>*</b></span><select className="form-select" value={driverLeaveForm.driverPersonId} onChange={(event) => setDriverLeaveForm((current) => ({ ...current, driverPersonId: event.target.value }))} required><option value="">選擇駕駛</option>{activeDrivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.driver_source === 'vendor' || driver.driverSource === 'vendor' ? '廠方人員' : driver.name}</option>)}</select></label>}
                <label className="form-field"><span className="field-label">假別 <b>*</b></span><select className="form-select" value={driverLeaveForm.leaveType} onChange={(event) => setDriverLeaveForm((current) => ({ ...current, leaveType: event.target.value }))} required>{['特休','補休','事假','病假','公假','婚假','喪假','其他'].map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
                <label className="form-field"><span className="field-label">請假日期 <b>*</b></span><RocDatePicker value={driverLeaveForm.leaveDate} ariaLabel="請假日期" onChange={(leaveDate) => setDriverLeaveForm((current) => ({ ...current, leaveDate }))} required /></label>
                <label className="form-field"><span className="field-label">開始時間 <b>*</b></span><TimeInput value={driverLeaveForm.startTime} required onChange={(startTime) => setDriverLeaveForm((current) => ({ ...current, startTime }))} /></label>
                <label className="form-field"><span className="field-label">結束時間 <b>*</b></span><TimeInput value={driverLeaveForm.endTime} required onChange={(endTime) => setDriverLeaveForm((current) => ({ ...current, endTime }))} /></label>
                <label className="form-field"><span className="field-label">請假時數 <b>*</b></span><input className="form-control" type="number" min="0.1" max="24" step="0.1" value={driverLeaveForm.leaveHours} onChange={(event) => setDriverLeaveForm((current) => ({ ...current, leaveHours: event.target.value }))} required /></label>
                <label className="form-field"><span className="field-label">代理人</span><select className="form-select" value={driverLeaveForm.substitutePersonId} onChange={(event) => setDriverLeaveForm((current) => ({ ...current, substitutePersonId: event.target.value }))}><option value="">未指定</option>{activeDrivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}</select></label>
              </div><button className="primary-action" type="submit">送出請假申請</button></form>}
              {driverLeaveSection === 'list' && <><h3>請假紀錄</h3><div className="table-responsive"><table className="data-table full-table"><thead><tr><th>姓名</th><th>假別</th><th>請假時數</th><th>請假日期</th><th>開始時間</th><th>結束時間</th><th>代理人</th><th>狀態</th>{canManageDriverRecords && <th>處理</th>}</tr></thead><tbody>{driverLeavePage.items.map((row) => <tr key={row.id}><td>{row.driver_name}</td><td>{row.leave_type || '—'}</td><td>{row.leave_hours == null ? '—' : `${Number(row.leave_hours)} 小時`}</td><td>{formatRocDate(String(row.start_date || '').slice(0,10))}</td><td>{formatClock(row.start_time)}</td><td>{formatClock(row.end_time)}</td><td>{row.substitute_name || '—'}</td><td>{driverRecordStatusLabels[row.status] || row.status}</td>{canManageDriverRecords && <td>{row.status === 'pending' && <><button className="trip-action-button" type="button" onClick={() => reviewDriverRecord('leaves',row.id,'approved')}>核准</button> <button className="trip-action-button return-action" type="button" onClick={() => reviewDriverRecord('leaves',row.id,'rejected')}>退回</button></>}</td>}</tr>)}</tbody></table></div><Pagination page={driverLeavePage.page} pageCount={driverLeavePage.pageCount} total={driverLeaves.length} onChange={(page) => setListPages((current) => ({ ...current, driverLeaves: page }))} /></>}
            </section>
          )}
          {activePage === 'driver-overtime' && (
            <section className="content-panel booking-panel">
              <div className="panel-heading"><div><p className="panel-kicker">DRIVER OVERTIME</p><h2>駕駛加班</h2><p>核准加班時數加入當年度可補休餘額；未補休時數可供系統外折現。</p></div></div>
              <div className="page-entry-tabs" role="tablist" aria-label="駕駛加班功能">
                <button type="button" className={driverOvertimeSection === 'apply' ? 'is-active' : ''} aria-selected={driverOvertimeSection === 'apply'} onClick={() => setDriverOvertimeSection('apply')}>申請加班</button>
                <button type="button" className={driverOvertimeSection === 'list' ? 'is-active' : ''} aria-selected={driverOvertimeSection === 'list'} onClick={() => setDriverOvertimeSection('list')}>加班清單</button>
              </div>
              {driverOvertimeSection === 'apply' && <form className="booking-form" onSubmit={submitDriverOvertime}><div className="form-grid">
                {canManageDriverRecords && <label className="form-field"><span className="field-label">姓名 <b>*</b></span><select className="form-select" value={driverOvertimeForm.driverPersonId} onChange={(event) => setDriverOvertimeForm((current) => ({ ...current, driverPersonId: event.target.value, executionId: '', dispatchId: '' }))} required><option value="">選擇駕駛</option>{activeDrivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.driver_source === 'vendor' || driver.driverSource === 'vendor' ? '廠方人員' : driver.name}</option>)}</select></label>}
                <label className="form-field"><span className="field-label">加班類別 <b>*</b></span><select className="form-select" value={driverOvertimeForm.overtimeType} onChange={(event) => setDriverOvertimeForm((current) => ({ ...current, overtimeType: event.target.value }))} required><option value="平日加班">平日加班</option><option value="假日加班">假日加班</option></select></label>
                <label className="form-field"><span className="field-label">加班日期 <b>*</b></span><RocDatePicker value={driverOvertimeForm.workDate} ariaLabel="加班日期" onChange={(workDate) => setDriverOvertimeForm((current) => ({ ...current, workDate, executionId: '', dispatchId: '' }))} required /></label>
                <label className="form-field"><span className="field-label">關聯執行單 <b>*</b></span><select className="form-select" value={driverOvertimeForm.executionId} onChange={(event) => {
                  const execution = overtimeEligibleExecutions.find((item) => String(item.id) === event.target.value);
                  const dispatchChoices = getExecutionDispatchChoices(execution, overtimeFormDriverPersonId, driverOvertimeForm.workDate);
                  setDriverOvertimeForm((current) => ({ ...current, executionId: event.target.value, dispatchId: dispatchChoices.length === 1 ? String(dispatchChoices[0].id || dispatchChoices[0].dispatchId) : '' }));
                }} required><option value="">請選擇當日已完成執行單</option>{overtimeEligibleExecutions.map((execution) => <option key={execution.id} value={execution.id}>{execution.executionNo} · {(execution.legs || []).map((leg) => leg.driverName).filter(Boolean).join('、')}</option>)}</select></label>
                <label className="form-field"><span className="field-label">關聯派車單 <b>*</b></span><select className="form-select" value={driverOvertimeForm.dispatchId} onChange={(event) => setDriverOvertimeForm((current) => ({ ...current, dispatchId: event.target.value }))} required disabled={!driverOvertimeForm.executionId}><option value="">請選擇加班所屬派車單</option>{selectedOvertimeDispatchChoices.map((dispatch) => <option key={dispatch.id || dispatch.dispatchId} value={dispatch.id || dispatch.dispatchId}>{getOvertimeDispatchLabel(dispatch)}</option>)}</select></label>
                <label className="form-field"><span className="field-label">開始時間 <b>*</b></span><TimeInput value={driverOvertimeForm.startTime} required onChange={(startTime) => setDriverOvertimeForm((current) => ({ ...current, startTime }))} /></label>
                <label className="form-field"><span className="field-label">結束時間 <b>*</b></span><TimeInput value={driverOvertimeForm.endTime} required onChange={(endTime) => setDriverOvertimeForm((current) => ({ ...current, endTime }))} /></label>
                <label className="form-field"><span className="field-label">加班時數 <b>*</b></span><input className="form-control" type="number" min="0.1" max="24" step="0.1" value={driverOvertimeForm.hours} onChange={(event) => setDriverOvertimeForm((current) => ({ ...current, hours: event.target.value }))} required /></label>
                <label className="form-field form-field-wide"><span className="field-label">加班事由 <b>*</b></span><input className="form-control" value={driverOvertimeForm.reason} onChange={(event) => setDriverOvertimeForm((current) => ({ ...current, reason: event.target.value }))} maxLength="500" required /></label>
              </div><button className="primary-action" type="submit">送出加班紀錄</button></form>}
              {driverOvertimeSection === 'list' && <><h3>加班紀錄</h3><div className="table-responsive"><table className="data-table full-table"><thead><tr><th>姓名</th><th>加班類別</th><th>加班事由</th><th>加班時數</th><th>加班日期</th><th>開始時間</th><th>結束時間</th><th>關聯執行單／派車單</th><th>狀態</th>{canManageDriverRecords && <th>處理</th>}</tr></thead><tbody>{driverOvertimePage.items.map((row) => <tr key={row.id}><td>{row.driver_name}</td><td>{row.overtime_type || '—'}</td><td>{row.reason}</td><td>{Number(row.hours)} 小時</td><td>{formatRocDate(String(row.work_date || '').slice(0,10))}</td><td>{formatClock(row.start_time)}</td><td>{formatClock(row.end_time)}</td><td>{[row.execution_no, row.dispatch_no].filter(Boolean).join('／') || '—'}</td><td>{driverRecordStatusLabels[row.status] || row.status}</td>{canManageDriverRecords && <td>{row.status === 'pending' && <><button className="trip-action-button" type="button" onClick={() => reviewDriverRecord('overtime',row.id,'approved')}>核准</button> <button className="trip-action-button return-action" type="button" onClick={() => reviewDriverRecord('overtime',row.id,'rejected')}>退回</button></>}</td>}</tr>)}</tbody></table></div><Pagination page={driverOvertimePage.page} pageCount={driverOvertimePage.pageCount} total={driverOvertime.length} onChange={(page) => setListPages((current) => ({ ...current, driverOvertime: page }))} /></>}
            </section>
          )}
          {activePage === 'driver-attendance' && canViewDriverAttendance && (
            <section className="content-panel booking-panel driver-attendance-panel">
              <div className="panel-heading"><div><p className="panel-kicker">DRIVER ATTENDANCE</p><h2>駕駛差勤</h2><p>特休、請假、加班與補休時數統計；加班時數依年度計算，未補休部分為可折現餘額。</p></div></div>
              <div className="page-entry-tabs" role="tablist" aria-label="駕駛差勤功能">
                {canManageMasterData && <button type="button" className={driverAttendanceSection === 'settings' ? 'is-active' : ''} aria-selected={driverAttendanceSection === 'settings'} onClick={() => setDriverAttendanceSection('settings')}>差勤設定</button>}
                {canManageDriverRecords && <button type="button" className={driverAttendanceSection === 'review' ? 'is-active' : ''} aria-selected={driverAttendanceSection === 'review'} onClick={() => setDriverAttendanceSection('review')}>差勤審核</button>}
                <button type="button" className={driverAttendanceSection === 'stats' ? 'is-active' : ''} aria-selected={driverAttendanceSection === 'stats'} onClick={() => setDriverAttendanceSection('stats')}>差勤統計</button>
              </div>
              {driverAttendanceSection !== 'review' && <>
              <div className="attendance-toolbar"><label className="form-field"><span className="field-label">年度</span><input className="form-control" type="number" min="2000" max="2100" value={attendanceYear} onChange={(event) => setAttendanceYear(event.target.value)} /></label><button className="primary-action" type="button" onClick={() => loadDriverAttendance(attendanceYear)}>查詢</button></div>
              {attendanceMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{attendanceMessage.error}</div>}
              {attendanceMessage.success && <div className="success-bar" role="status"><Check size={16} />{attendanceMessage.success}</div>}
              {driverAttendance.length ? <div className="table-responsive"><table className="data-table full-table attendance-table"><thead><tr><th>姓名</th><th>特休額度</th><th>特休已用</th><th>特休剩餘</th><th>總請假時數</th><th>加班時數</th><th>補休已用</th><th>可補休／折現餘額</th>{driverAttendanceSection === 'settings' && canManageMasterData && <th>設定額度</th>}</tr></thead><tbody>{driverAttendance.map((row) => <tr key={row.driver_person_id}><td>{row.driver_name}</td><td>{Number(row.special_leave_allotted)} 小時</td><td>{Number(row.special_leave_used)} 小時</td><td><strong>{Number(row.special_leave_remaining)} 小時</strong></td><td>{Number(row.total_leave_hours)} 小時</td><td>{Number(row.overtime_hours)} 小時</td><td>{Number(row.comp_leave_used)} 小時</td><td><strong>{Number(row.overtime_remaining)} 小時</strong></td>{driverAttendanceSection === 'settings' && canManageMasterData && <td><div className="attendance-allowance-editor"><input className="form-control" type="number" min={row.special_leave_used} max="9999" step="0.1" aria-label={`${row.driver_name} ${attendanceYear} 年特休額度`} value={attendanceAllowances[row.driver_person_id] ?? row.special_leave_allotted} onChange={(event) => setAttendanceAllowances((current) => ({ ...current, [row.driver_person_id]: event.target.value }))} /><button className="trip-action-button" type="button" onClick={() => saveDriverAllowance(row.driver_person_id)} disabled={savingAllowanceId === row.driver_person_id}>{savingAllowanceId === row.driver_person_id ? '儲存中' : '儲存'}</button></div></td>}</tr>)}</tbody></table></div> : <EmptyState title="目前沒有在職駕駛" message="建立在職駕駛人員後，差勤時數會列在這裡。" />}
              </>}
              {driverAttendanceSection === 'review' && canManageDriverRecords && <div className="attendance-approval-queues"><section><h3>請假審核</h3><div className="table-responsive"><table className="data-table full-table"><thead><tr><th>駕駛</th><th>假別</th><th>日期</th><th>時數</th><th>代理人</th><th>狀態</th><th>處理</th></tr></thead><tbody>{driverLeaves.map((row) => <tr key={row.id}><td>{row.driver_name}</td><td>{row.leave_type || '—'}</td><td>{formatRocDate(String(row.start_date || '').slice(0,10))}</td><td>{row.leave_hours == null ? '—' : `${Number(row.leave_hours)} 小時`}</td><td>{row.substitute_name || '未指定'}</td><td>{driverRecordStatusLabels[row.status] || row.status}</td><td>{row.status === 'pending' && <><button className="trip-action-button" type="button" onClick={() => reviewDriverRecord('leaves',row.id,'approved')}>核准</button> <button className="trip-action-button return-action" type="button" onClick={() => reviewDriverRecord('leaves',row.id,'rejected')}>退回</button></>}</td></tr>)}</tbody></table></div></section><section><h3>加班審核</h3><div className="table-responsive"><table className="data-table full-table"><thead><tr><th>駕駛</th><th>類別</th><th>日期</th><th>時數</th><th>事由</th><th>狀態</th><th>處理</th></tr></thead><tbody>{driverOvertime.map((row) => <tr key={row.id}><td>{row.driver_name}</td><td>{row.overtime_type || '—'}</td><td>{formatRocDate(String(row.work_date || '').slice(0,10))}</td><td>{Number(row.hours)} 小時</td><td>{row.reason}</td><td>{driverRecordStatusLabels[row.status] || row.status}</td><td>{row.status === 'pending' && <><button className="trip-action-button" type="button" onClick={() => reviewDriverRecord('overtime',row.id,'approved')}>核准</button> <button className="trip-action-button return-action" type="button" onClick={() => reviewDriverRecord('overtime',row.id,'rejected')}>退回</button></>}</td></tr>)}</tbody></table></div></section></div>}
            </section>
          )}
          {activePage === 'reports' && canViewReports && (
            <section className="content-panel reports-panel">
              <div className="panel-heading">
                <div>
                  <p className="panel-kicker">OPERATIONS REPORT</p>
                  <h2>{selectedReportKey ? reportSections.find((section) => section.key === selectedReportKey)?.title : '營運報表'}</h2>
                  <p>{selectedReportKey ? reportSections.find((section) => section.key === selectedReportKey)?.description : '選擇要查閱的報表清冊。'}</p>
                </div>
                {selectedReportKey
                  ? <button className="secondary-action" type="button" onClick={() => { setSelectedReportKey(''); setSelectedReportEntry(null); }}><ChevronLeft size={16} />返回報表一覽</button>
                  : <button className="primary-action" type="button" onClick={() => downloadReportWorkbook('營運報表.xlsx', reportWorkbookSections.map((section) => ({
                    title: section.title,
                    columns: getReportExportColumns(reportExportColumns[section.key]),
                    rows: getReportExportRows(section.rows),
                  })))}>下載四分頁活頁簿</button>}
              </div>
              {!selectedReportKey ? (
                <>
                  <div className="report-filters">
                    <label className="form-field"><span className="field-label">四分頁起始日期</span><RocDatePicker value={reportWorkbookDateRange.startDate} ariaLabel="四分頁起始日期" onChange={(startDate) => setReportWorkbookDateRange((current) => ({ ...current, startDate }))} /></label>
                    <label className="form-field"><span className="field-label">四分頁結束日期</span><RocDatePicker value={reportWorkbookDateRange.endDate} ariaLabel="四分頁結束日期" onChange={(endDate) => setReportWorkbookDateRange((current) => ({ ...current, endDate }))} /></label>
                  </div>
                  <div className="report-entry-grid">
                    {reportSections.map((section) => (
                      <button className="report-entry-card" type="button" key={section.key} onClick={() => { setSelectedReportKey(section.key); setSelectedReportEntry(null); }}>
                        <span className="report-entry-icon"><Activity size={19} /></span>
                        <span className="report-entry-copy"><strong>{section.title}</strong><small>{section.description}</small></span>
                        <ChevronRight size={18} />
                      </button>
                    ))}
                  </div>
                </>
              ) : reportSections.filter((section) => section.key === selectedReportKey).map((section) => (
                <section className="report-analysis-card report-register report-readable" key={section.key}>
                  <div className="report-subheading"><div><h3>{section.title}</h3><p>可使用日期、單位與關鍵字縮小清單；開啟單筆可查看完整資料。</p></div><button className="primary-action" type="button" onClick={() => downloadReportWorkbook(({ execution: '派車單執行總表.xlsx', traffic: '交通費清冊.xlsx', overtime: '加班費清單.xlsx', driver: '駕駛執行清冊.xlsx' })[section.key], [{
                    title: section.title,
                    columns: getReportExportColumns(reportExportColumns[section.key]),
                    rows: getReportExportRows(section.rows),
                  }])}>下載此報表 Excel</button></div>
                  <div className="report-filters"><label className="form-field"><span className="field-label">起始日期</span><RocDatePicker value={reportFilters[section.key].startDate} ariaLabel="起始日期" onChange={(startDate) => setReportFilters((current) => ({ ...current, [section.key]: { ...current[section.key], startDate } }))} /></label><label className="form-field"><span className="field-label">結束日期</span><RocDatePicker value={reportFilters[section.key].endDate} ariaLabel="結束日期" onChange={(endDate) => setReportFilters((current) => ({ ...current, [section.key]: { ...current[section.key], endDate } }))} /></label><label className="form-field"><span className="field-label">單位</span><select className="form-select" value={reportFilters[section.key].unitId} onChange={(event) => setReportFilters((current) => ({ ...current, [section.key]: { ...current[section.key], unitId: event.target.value } }))}><option value="all">全部單位</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}</select></label><label className="form-field"><span className="field-label">關鍵字</span><input className="form-control" placeholder="派車單、案號、住民或駕駛" value={reportFilters[section.key].keyword} onChange={(event) => setReportFilters((current) => ({ ...current, [section.key]: { ...current[section.key], keyword: event.target.value } }))} /></label></div>
                  <div className="table-responsive report-summary-table-wrap"><table className="data-table full-table report-summary-table"><thead><tr>{section.summaryKeys.map((key) => <th key={key}>{reportLabels[key]}</th>)}<th>完整資料</th></tr></thead><tbody>{section.rows.map((row, index) => <tr key={`${row.id || row.executionNo}-${index}`}>{section.summaryKeys.map((key) => { const isFee = key === 'fee' || /^dispatch\d+Fee$/.test(key); return <td key={key} data-label={reportLabels[key]} className={isFee ? 'report-summary-emphasis' : ''}>{isFee && row[key] !== '' && row[key] != null ? `NT$ ${Number(row[key] || 0).toLocaleString('zh-TW')}` : key === 'date' ? formatRocDate(String(row[key] || '').slice(0,10)) : row[key] ?? (key === 'mileage' && row.mileageDeduplicated ? '' : '—')}</td>; })}<td data-label="完整資料"><button className="report-detail-open" type="button" onClick={() => setSelectedReportEntry({ sectionKey: section.key, row })}>查看完整資料</button></td></tr>)}{!section.rows.length && <tr><td colSpan={section.summaryKeys.length + 1} className="report-analysis-empty">目前沒有符合條件的資料</td></tr>}</tbody></table></div>
                </section>
              ))}
              {selectedReportEntry && (() => {
                const section = reportSections.find((item) => item.key === selectedReportEntry.sectionKey);
                const row = selectedReportEntry.row;
                if (!section) return null;
                return <div className="edit-dialog-backdrop report-detail-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedReportEntry(null); }}>
                  <section className="edit-dialog report-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="report-detail-title">
                    <div className="panel-heading"><div><p className="panel-kicker">{section.title}</p><h2 id="report-detail-title">完整資料</h2></div><button className="icon-button" type="button" aria-label="關閉完整資料" title="關閉" onClick={() => setSelectedReportEntry(null)}><X size={18} /></button></div>
                    <dl className="report-detail-fields">{section.columns.map((column) => <div className="report-detail-field" key={column.key}><dt>{column.header}</dt><dd>{column.key === 'fee' ? `NT$ ${Number(row[column.key] || 0).toLocaleString('zh-TW')}` : column.key === 'date' ? formatRocDate(String(row[column.key] || '').slice(0,10)) : row[column.key] ?? (column.key === 'mileage' && row.mileageDeduplicated ? '' : '—')}</dd></div>)}</dl>
                    {section.key === 'overtime' && canManageDriverRecords && (() => {
                      const selection = overtimeLinkSelections[row.id] || {};
                      const executionId = selection.executionId ?? String(row.execution_id || '');
                      const execution = completedTrips.find((item) => String(item.id) === executionId);
                      const dispatchChoices = getExecutionDispatchChoices(execution, row.driver_person_id, row.date);
                      const dispatchId = selection.dispatchId ?? (row.dispatch_id ? String(row.dispatch_id) : dispatchChoices.length === 1 ? String(dispatchChoices[0].id || dispatchChoices[0].dispatchId) : '');
                      const linked = Boolean(row.execution_id && row.dispatch_id);
                      const eligibleExecutions = completedTrips.filter((item) => (item.legs || []).some((leg) => String(leg.scheduledStartTime || '').slice(0, 10) === row.date && Number(leg.driverPersonId) === Number(row.driver_person_id)));
                      return <div className="report-detail-link"><strong>關聯執行單／派車單</strong>{linked ? <span>{row.executionNo || '—'} · {row.dispatchNos || '—'}</span> : <div className="attendance-allowance-editor">
                        <select className="form-select" value={executionId} onChange={(event) => {
                          const nextExecution = eligibleExecutions.find((item) => String(item.id) === event.target.value);
                          const nextDispatches = getExecutionDispatchChoices(nextExecution, row.driver_person_id, row.date);
                          setOvertimeLinkSelections((current) => ({ ...current, [row.id]: { executionId: event.target.value, dispatchId: nextDispatches.length === 1 ? String(nextDispatches[0].id || nextDispatches[0].dispatchId) : '' } }));
                        }}><option value="">選擇執行單</option>{eligibleExecutions.map((item) => <option key={item.id} value={item.id}>{item.executionNo}</option>)}</select>
                        <select className="form-select" value={dispatchId} disabled={!executionId} onChange={(event) => setOvertimeLinkSelections((current) => ({ ...current, [row.id]: { ...current[row.id], executionId, dispatchId: event.target.value } }))}><option value="">選擇派車單</option>{dispatchChoices.map((dispatch) => <option key={dispatch.id || dispatch.dispatchId} value={dispatch.id || dispatch.dispatchId}>{getOvertimeDispatchLabel(dispatch)}</option>)}</select>
                        <button className="trip-action-button" type="button" onClick={() => linkDriverOvertime(row.id, executionId, dispatchId)} disabled={!executionId || !dispatchId}>關聯</button>
                      </div>}</div>;
                    })()}
                  </section>
                </div>;
              })()}
            </section>
          )}          {activePage === 'dispatch-history' && canOperateFleet && (
            <section className="content-panel full-panel audit-panel">
              <div className="panel-heading">
                <div><p className="panel-kicker">DISPATCH AUDIT TRAIL</p><h2>派車異動歷程 <span className="heading-count">{filteredDispatchAuditLogs.length}</span></h2></div>
                <span className="panel-icon"><History size={18} /></span>
              </div>
              {loading ? <div className="loading-lines"><span /><span /></div> : filteredDispatchAuditLogs.length ? (
                <><Pagination page={auditPage.page} pageCount={auditPage.pageCount} total={filteredDispatchAuditLogs.length} onChange={(page) => setListPages((current) => ({ ...current, audit: page }))} /><div className="table-responsive">
                  <table className="data-table full-table audit-table">
                    <thead><tr><th>異動時間</th><th>派車單號</th><th>異動類型</th><th>操作人員</th><th>異動內容</th></tr></thead>
                    <tbody>{auditPage.items.map((audit) => (
                      <tr key={audit.id}>
                        <td>{formatDate(audit.createdAt, { year: 'numeric' })}</td>
                        <td><strong className="primary-cell">{dispatches.find((item) => Number(item.id) === Number(audit.entityId))?.request_no || '資料已不存在'}</strong></td>
                        <td><span className={`audit-action-badge ${audit.action === 'cancel' ? 'is-cancel' : 'is-reassign'}`}>{({ assign: '安排派車', reassign: '調整派車', date_change: '調整用車日期', cancel: '取消派車' })[audit.action] || '其他異動'}</span></td>
                        <td>{audit.actor}</td>
                        <td className="audit-details-cell">{formatAuditDetails(audit, vehicles, persons)}{audit.notes && <span className="secondary-cell">備註：{audit.notes}</span>}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div><Pagination page={auditPage.page} pageCount={auditPage.pageCount} total={filteredDispatchAuditLogs.length} onChange={(page) => setListPages((current) => ({ ...current, audit: page }))} /></>
              ) : <EmptyState title={search ? '找不到符合的派車異動' : '目前沒有派車異動紀錄'} message={search ? '請換一組搜尋文字。' : '取消或重排派車後，系統會在這裡留下紀錄。'} />}
            </section>
          )}
          {activePage === 'requests' && (
            <>
              <section className="content-panel full-panel request-list-panel">
                <div className="panel-heading">
                  <div><p className="panel-kicker">DISPATCH ORDERS</p><h2>派車單 <span className="heading-count">{filteredRequests.length}</span></h2></div>
                  {canDispatchCurrentMonthItineraries && <button className="primary-action" type="button" onClick={dispatchCurrentMonthItineraries} disabled={dispatchingCurrentMonthItineraries || refreshing} title="依系統目前月份派發固定行程">
                    <CalendarDays size={15} />{dispatchingCurrentMonthItineraries ? '派車中…' : '派本月固定行程派車單'}
                  </button>}
                </div>
                {currentMonthItineraryStatus.error && <div className="form-error" role="alert"><CircleAlert size={16} />{currentMonthItineraryStatus.error}</div>}
                {currentMonthItineraryStatus.success && <div className="success-bar" role="status"><Check size={16} />{currentMonthItineraryStatus.success}</div>}
                {currentMonthItineraryStatus.warning && <div className="form-notice" role="status">{currentMonthItineraryStatus.warning}</div>}
                <div className="request-filter-bar" aria-label={"\u6d3e\u8eca\u55ae\u7be9\u9078\u689d\u4ef6"}>
                  <label><span>{"\u6d3e\u8eca\u55ae\u865f"}</span><input value={requestFilters.requestNo} onChange={(event) => { setListPages((current) => ({ ...current, requests: 1 })); setRequestFilters((current) => ({ ...current, requestNo: event.target.value })); }} placeholder={"\u8f38\u5165\u6d3e\u8eca\u55ae\u865f"} /></label>
                  <label><span>{"\u55ae\u4f4d"}</span><select value={requestFilters.unit} onChange={(event) => { setListPages((current) => ({ ...current, requests: 1 })); setRequestFilters((current) => ({ ...current, unit: event.target.value })); }}><option value="">{"\u5168\u90e8\u55ae\u4f4d"}</option>{[...new Set(requests.map((request) => request.unit_name || request.unitName).filter(Boolean))].sort().map((unit) => <option key={unit} value={unit}>{unit}</option>)}</select></label>
                  <label><span>{"\u8eca\u8f1b"}</span><select value={requestFilters.vehicleId} onChange={(event) => { setListPages((current) => ({ ...current, requests: 1 })); setRequestFilters((current) => ({ ...current, vehicleId: event.target.value })); }}><option value="">{"\u5168\u90e8\u8eca\u8f1b"}</option>{vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plateNo || vehicle.plate_no}</option>)}</select></label>
                  <label><span>用車日期</span><RocDatePicker value={requestFilters.date} ariaLabel="派車單用車日期篩選" onChange={(date) => { setListPages((current) => ({ ...current, requests: 1 })); setRequestFilters((current) => ({ ...current, date })); }} /></label>
                  <button type="button" className="request-filter-reset" onClick={() => { setListPages((current) => ({ ...current, requests: 1 })); setRequestFilters({ requestNo: "", unit: "", vehicleId: "", date: "" }); }}>{"\u6e05\u9664\u689d\u4ef6"}</button>
                </div>
                {loading ? <div className="loading-lines"><span /><span /><span /></div> : filteredRequests.length ? (
                  <><div className="table-responsive"><table className="data-table full-table">
                    <thead><tr><th>{"\u6d3e\u8eca\u55ae\u865f"}</th><th>{"\u7533\u8acb\u4eba"}</th><th>{"\u55ae\u4f4d"}</th><th>{"\u9810\u8a08\u7528\u8eca\u6642\u9593"}</th><th>{"\u985e\u5225"}</th><th>{"\u5730\u9ede"}</th><th>{"\u4f4f\u6c11\uff0f\u4e8b\u7531"}</th><th>{"\u8eab\u5206"}</th><th>{"\u72c0\u614b"}</th><th>{"\u64cd\u4f5c"}</th></tr></thead>
                    <tbody>{requestPage.items.map((request) => <tr key={request.id}>
                      <td><strong className="primary-cell">{request.requestNo}</strong></td>
                      <td>{request.requester_name || request.created_by_name || request.requesterName || '—'}</td>
                      <td>{request.unit_name || request.unitName || '—'}</td>
                      <td className="request-use-time"><strong>{formatRocDate(getTaipeiDocumentDateTime(request.startTime || request.start_time).date)}</strong><span>{getTaipeiDocumentDateTime(request.startTime || request.start_time).time}{"\u2013"}{getTaipeiDocumentDateTime(request.endTime || request.end_time).time}</span></td>
                      <td>{getRequestCategoryLabel(request) || '—'}</td>
                      <td>{request.destination || '—'}</td>
                      <td className="request-resident-reason">{dailyItineraryLabels[request.dailyItineraryType || request.daily_itinerary_type] || getRequestBusinessReason(request) || (getRequestCategoryCode(request) === 'official_business' ? "\u8a73\u95b1\u5b8c\u6574\u5167\u5bb9" : (request.residentName || request.resident_name || "\u2014"))}</td>
                      <td>{({ public: '公費', private: '自費' })[request.paymentType || request.payment_type] || '—'}</td>
                      <td><StatusBadge status={request.status} /></td>
                      <td><div className="dispatch-inline-actions">
                        <button className="trip-action-button" type="button" onClick={() => setSelectedRequestDetail({ ...request, assignedVehicleType: getRequestAssignedVehicleType(request) })}><List size={14} />完整內容</button>
                        {!request.dailyItineraryType && !request.daily_itinerary_type && <button className="trip-action-button" type="button" onClick={() => printSavedRequest(request)}><Printer size={14} />列印</button>}
                        {canOperateFleet && ['submitted', 'pending'].includes(request.status) && <button className="trip-action-button" type="button" onClick={() => { const reason = window.prompt('請填寫退回補正原因'); if (reason?.trim()) requestAction(request, 'status', { status: 'pending_correction', correctionReason: reason }); }}>退回補正</button>}
                        {canOperateFleet && !['completed', 'cancelled', 'rejected', 'voided'].includes(request.status) && <button className="trip-action-button return-action" type="button" onClick={() => { const reason = window.prompt('請填寫調度室作廢原因'); if (reason?.trim()) requestAction(request, 'void', { reason }); }}>作廢派車單</button>}
                        {false && ['submitted', 'pending', 'pending_correction', 'approved', 'assigned'].includes(request.status) && <button className="trip-action-button return-action" type="button" onClick={() => { const reason = window.prompt('請填寫取消原因'); if (reason?.trim()) requestAction(request, 'cancel', { reason }); }}>取消</button>}
                        {request.status === 'cancellation_requested' && canOperateFleet && <><button className="trip-action-button" type="button" onClick={() => { const reason = window.prompt('審核說明（同意）'); if (reason?.trim()) requestAction(request, 'review', { decision: 'approve', reason }); }}>同意取消</button><button className="trip-action-button return-action" type="button" onClick={() => { const reason = window.prompt('請填寫不同意原因'); if (reason?.trim()) requestAction(request, 'review', { decision: 'reject', reason }); }}>不同意</button></>}
                      </div></td>
                    </tr>)}</tbody>
                  </table></div>
                  <Pagination page={requestPage.page} pageCount={requestPage.pageCount} total={filteredRequests.length} onChange={(page) => setListPages((current) => ({ ...current, requests: page }))} /></>
                ) : <EmptyState title="找不到派車單" message={search ? '試試其他搜尋文字。' : '目前尚無派車單；申請人可透過 BOOK 表單送出。'} />}
              </section>
            </>
          )}
          {activePage === 'dispatches' && (
            <>
              {dispatchSuccess && <div className="success-bar" role="status"><Check size={17} />{dispatchSuccess}</div>}
              {tripMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{tripMessage.error}</div>}
              {tripMessage.success && <div className="success-bar" role="status"><Check size={17} />{tripMessage.success}</div>}
              {canOperateFleet && <section className="content-panel full-panel pending-dispatch-panel request-list-panel">
                <div className="panel-heading">
                  <div><p className="panel-kicker">REQUEST QUEUE</p><h2>{'\u5f85\u5b89\u6392\u6d3e\u8eca\u55ae'} <span className="heading-count">{filteredPendingDispatchRequests.length}</span></h2></div>
                </div>
                <div className="request-filter-bar pending-request-filter-bar" aria-label={"\u5f85\u5b89\u6392\u6d3e\u8eca\u55ae\u7be9\u9078\u689d\u4ef6"}>
                  <label><span>{"\u6d3e\u8eca\u55ae\u865f"}</span><input value={pendingRequestFilters.requestNo} onChange={(event) => { setListPages((current) => ({ ...current, pending: 1 })); setPendingRequestFilters((current) => ({ ...current, requestNo: event.target.value })); }} placeholder={"\u8f38\u5165\u6d3e\u8eca\u55ae\u865f"} /></label>
                  <label><span>{"\u55ae\u4f4d"}</span><select value={pendingRequestFilters.unit} onChange={(event) => { setListPages((current) => ({ ...current, pending: 1 })); setPendingRequestFilters((current) => ({ ...current, unit: event.target.value })); }}><option value="">{"\u5168\u90e8\u55ae\u4f4d"}</option>{[...new Set(pendingDispatchRequests.map((request) => request.unit_name || request.unitName).filter(Boolean))].sort().map((unit) => <option key={unit} value={unit}>{unit}</option>)}</select></label>
                  <label><span>用車日期</span><RocDatePicker value={pendingRequestFilters.date} ariaLabel="待安排用車日期篩選" onChange={(date) => { setListPages((current) => ({ ...current, pending: 1 })); setPendingRequestFilters((current) => ({ ...current, date })); }} /></label>
                  <button type="button" className="request-filter-reset" onClick={() => { setListPages((current) => ({ ...current, pending: 1 })); setPendingRequestFilters({ requestNo: "", unit: "", date: "" }); }}>{"\u6e05\u9664\u689d\u4ef6"}</button>
                </div>
                {loading ? <div className="loading-lines"><span /><span /><span /></div> : filteredPendingDispatchRequests.length ? (
                  <>
                    {renderPendingDispatchTable(pendingPage.items)}
                    <Pagination page={pendingPage.page} pageCount={pendingPage.pageCount} total={filteredPendingDispatchRequests.length} onChange={(page) => setListPages((current) => ({ ...current, pending: page }))} />
                  </>
                ) : <EmptyState title={pendingRequestFilters.requestNo || pendingRequestFilters.unit || pendingRequestFilters.date ? '\u627e\u4e0d\u5230\u5f85\u5b89\u6392\u6848\u4ef6' : '\u76ee\u524d\u6c92\u6709\u5f85\u5b89\u6392\u6848\u4ef6'} message={pendingRequestFilters.requestNo || pendingRequestFilters.unit ? '\u8acb\u63db\u4e00\u7d44\u641c\u5c0b\u6587\u5b57\u3002' : '\u65b0\u7684\u9810\u7d04\u9001\u51fa\u5f8c\u6703\u51fa\u73fe\u5728\u9019\u88e1\u3002'} />}
              </section>


}
              <section className="content-panel full-panel dispatch-assigned-panel">
                <div className="panel-heading dispatch-calendar-heading">
                  <div><p className="panel-kicker">DISPATCH ASSIGNMENTS</p><h2>已派車 <span className="heading-count">{filteredDispatches.length}</span></h2></div>
                  {canOperateFleet && <div className="calendar-view-toggle" role="group" aria-label="Dispatch calendar view">
                    <button className={calendarOpen ? 'selected' : ''} type="button" onClick={() => { setCalendarDate(addCalendarDays(new Date(), 1)); setCalendarFiltersOpen(false); setCalendarOpen(true); }}><CalendarDays size={15} />{"\u65e5\u66c6"}</button>
                  </div>}
                </div>
                <div className="request-filter-bar" aria-label="已派車篩選條件">
                  <label><span>派車單／執行單</span><input value={requestFilters.requestNo} onChange={(event) => { setListPages((current) => ({ ...current, requests: 1, dispatches: 1 })); setRequestFilters((current) => ({ ...current, requestNo: event.target.value })); }} placeholder="輸入派車單號或執行單號" /></label>
                  <label><span>單位</span><select value={requestFilters.unit} onChange={(event) => { setListPages((current) => ({ ...current, requests: 1, dispatches: 1 })); setRequestFilters((current) => ({ ...current, unit: event.target.value })); }}><option value="">全部單位</option>{[...new Set(requests.map((request) => request.unit_name || request.unitName).filter(Boolean))].sort().map((unit) => <option key={unit} value={unit}>{unit}</option>)}</select></label>
                  <label><span>車輛</span><select value={requestFilters.vehicleId} onChange={(event) => { setListPages((current) => ({ ...current, requests: 1, dispatches: 1 })); setRequestFilters((current) => ({ ...current, vehicleId: event.target.value })); }}><option value="">全部車輛</option>{vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plateNo || vehicle.plate_no}</option>)}</select></label>
                  <label><span>用車日期</span><RocDatePicker value={requestFilters.date} ariaLabel="已派車用車日期篩選" onChange={(date) => { setListPages((current) => ({ ...current, requests: 1, dispatches: 1 })); setRequestFilters((current) => ({ ...current, date })); }} /></label>
                  <button type="button" className="request-filter-reset" onClick={() => { setListPages((current) => ({ ...current, requests: 1, dispatches: 1 })); setRequestFilters({ requestNo: '', unit: '', vehicleId: '', date: '' }); }}>清除條件</button>
                </div>
                {loading ? <div className="loading-lines"><span /><span /></div> : filteredDispatches.length ? (
                  <><div className="table-responsive"><table className="data-table full-table">
                    <thead><tr><th>派車單</th><th>住民／事由</th><th>車號</th><th>駕駛</th><th>預計用車時間</th><th>地點</th><th>狀態</th><th>行程操作</th></tr></thead>
                    <tbody>{dispatchPage.items.map((dispatch) => {
                      const isReassigning = reassigningDispatchId === dispatch.id;
                      const isEditingDestination = editingDestinationId === dispatch.id;
                      const dispatchSchedule = dispatch.legs?.find((leg) => leg.legType === 'outbound') || dispatch.legs?.[0];
                      const request = requestsById.get(Number(dispatch.requestId));
                      const residentReason = dailyItineraryLabels[request?.dailyItineraryType || request?.daily_itinerary_type]
                        || request?.residentName || request?.resident_name || getRequestBusinessReason(request) || '—';
                      const dispatchStart = dispatch.scheduledStartTime || dispatchSchedule?.scheduledStartTime;
                      const dispatchEnd = dispatch.scheduledEndTime || dispatchSchedule?.scheduledEndTime;
                      const destination = dispatchSchedule?.destination || request?.destination;
                      const executionLinks = [...new Map((dispatch.legs || [])
                        .flatMap((leg) => (leg.executionLinks || []).filter((link) => link.active && link.status !== 'cancelled'))
                        .map((link) => [Number(link.id), link])).values()];
                      const terminal = ['completed', 'cancelled', 'rejected'].includes(dispatch.tripStatus || dispatch.dispatchStatus);
                      return (
                        <Fragment key={dispatch.id}>
                          <tr key={dispatch.id}>
                            <td><strong className="primary-cell">{dispatch.request_no || `派車單 #${dispatch.id}`}</strong>{executionLinks.length > 0 && <span className="secondary-cell">執行單：{executionLinks.map((link, index) => <Fragment key={link.id}>{index > 0 && ' / '}<button className="execution-inline-link" type="button" onClick={() => openLinkedExecution(link.id)}>{link.executionNo}</button></Fragment>)}</span>}</td>
                            <td>{residentReason}</td>
                            <td>{dispatch.plate_no || '\u5f85\u5b89\u6392'}</td><td>{dispatch.driver_name || '\u5f85\u5b89\u6392'}</td>
                            <td className="request-use-time">
                              <strong>{dispatchStart ? calendarDateLabel(dispatchStart, { year: 'numeric' }) : '—'}</strong>
                              <span>{dispatchStart ? calendarTimeLabel(dispatchStart) : '—'}–{dispatchEnd ? calendarTimeLabel(dispatchEnd) : '—'}</span>
                            </td>
                            <td>{destination || '—'}</td>
                            <td><StatusBadge status={dispatch.tripStatus || dispatch.dispatchStatus} /></td>
                            <td>
                              <div className="dispatch-inline-actions">
                                <button className="trip-action-button" type="button" onClick={() => setSelectedCalendarDispatch(dispatch)}><List size={14} />完整內容</button>
                                {canEditDestination && ['assigned', 'approved'].includes(dispatch.tripStatus || dispatch.dispatchStatus) && <button className="trip-action-button" type="button" onClick={() => isEditingDestination ? setEditingDestinationId(null) : openDestinationForm(dispatch)}>修正地點</button>}
                                {canOperateFleet && !terminal && <>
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
                          {canEditDestination && isEditingDestination && <tr key={`${dispatch.id}-destination`}><td colSpan={8}><form className="dispatch-assignment-form" onSubmit={(event) => submitDestinationChange(event, dispatch)}>
                            {destinationError && <div className="form-error" role="alert"><CircleAlert size={16} />{destinationError}</div>}
                            <div className="dispatch-form-grid"><label className="form-field"><span className="field-label">修正後目的地 <b>*</b></span><input className="form-control" value={destinationForm.destination} onChange={(event) => setDestinationForm((current) => ({ ...current, destination: event.target.value }))} maxLength={200} required /></label><label className="form-field"><span className="field-label">異動原因 <b>*</b></span><input className="form-control" value={destinationForm.reason} onChange={(event) => setDestinationForm((current) => ({ ...current, reason: event.target.value }))} maxLength={500} required /></label></div>
                            <div className="dispatch-form-footer"><span>系統會保留原地點及異動原因並更新報表；儲存後請通知駕駛與申請單位，已列印紙本不必重新送單。</span><div className="inline-form-actions"><button className="trip-action-button return-action" type="button" onClick={() => setEditingDestinationId(null)}>取消</button><button className="primary-action" type="submit">儲存地點</button></div></div>
                          </form></td></tr>}
                          {canOperateFleet && isReassigning && (
                            <tr key={`${dispatch.id}-reassign`}>
                              <td colSpan={8}>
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
                                        {activePersons.map((driver) => <option key={driver.id} value={driver.id}>{driver.driver_source === 'vendor' || driver.driverSource === 'vendor' ? '廠方人員' : driver.name}</option>)}
                                      </select>
                                    </label>
                                    <label className="form-field">
                                      <span className="field-label">重排出車 <b>*</b></span>
                                      <DateTimeSelect value={reassignmentForm.scheduledStartTime} onChange={(scheduledStartTime) => setReassignmentForm((current) => ({ ...current, scheduledStartTime, scheduledEndTime: current.scheduledEndTime && current.scheduledEndTime < scheduledStartTime ? '' : current.scheduledEndTime }))} />
                                    </label>
                                    <label className="form-field">
                                      <span className="field-label">重排還車 <b>*</b></span>
                                      <DateTimeSelect value={reassignmentForm.scheduledEndTime} onChange={(scheduledEndTime) => setReassignmentForm((current) => ({ ...current, scheduledEndTime }))} />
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
                  <Pagination page={dispatchPage.page} pageCount={dispatchPage.pageCount} total={filteredDispatches.length} onChange={(page) => setListPages((current) => ({ ...current, dispatches: page }))} /></>
                ) : <EmptyState title="尚無派車資料" message="完成派車後會列在這裡。" />}
              </section>
            </>
          )}
          {printRequest && <div className="print-only request-paper-print-view"><DispatchRequestPrint {...printRequest} /></div>}
          {selectedRequestDetail && <RequestDetailDialog request={selectedRequestDetail} onClose={() => setSelectedRequestDetail(null)} />}
          {activePage === 'executions' && (
            <>
              {dispatchSuccess && <div className="success-bar" role="status"><Check size={17} />{dispatchSuccess}</div>}
              {tripMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{tripMessage.error}</div>}
              {tripMessage.success && <div className="success-bar" role="status"><Check size={17} />{tripMessage.success}</div>}
              {canOperateFleet && !executionDetailId && <section className="content-panel booking-panel">
                <div className="panel-heading"><div><p className="panel-kicker">EXECUTION SHEET</p><h2>依派車單建立執行單</h2><p>先選擇派車單，再依紙本建立執行單號 1；紙本有第二筆時，可在同一張派車單新增執行單號 2。</p></div></div>
                {dispatchError && <div className="form-error" role="alert"><CircleAlert size={16} />{dispatchError}</div>}
                <div className="form-grid execution-create-grid">
                  <label className="form-field form-field-wide execution-create-dispatch">
                    <span className="field-label">選擇派車單 <b>*</b></span>
                    <select className="form-select" value={executionCreateForm.dispatchId} onChange={(event) => {
                      const dispatchId = event.target.value;
                      setExecutionCreateForm({ dispatchId });
                      setDispatchError('');
                      setDispatchSuccess('');
                    }}>
                      <option value="">選擇要建立執行單的派車單</option>
                      {executionCreateCandidates.map((candidate) => (
                        <option key={candidate.dispatchId} value={String(candidate.dispatchId)}>
                          {[getExecutionDispatchLabel(candidate), candidate.scheduledDate,
                            `已建立 ${candidate.executionCount}/${candidate.maxExecutionCount} 筆`].filter(Boolean).join(' · ')}
                        </option>
                      ))}
                    </select>
                  </label>
                  {selectedExecutionPrimaryDispatch ? <>
                    <section className="execution-primary-dispatch form-field-wide">
                      <div className="execution-primary-dispatch-heading">
                        <div>
                          <strong>{selectedExecutionPrimaryDispatch.requestNo}</strong>
                          <span>{[
                            selectedExecutionPrimaryDispatch.residentNames.join('、') || selectedExecutionPrimaryDispatch.subject || '未提供住民／事由',
                            selectedExecutionPrimaryDispatch.residentNames.length
                              && selectedExecutionPrimaryDispatch.subject !== selectedExecutionPrimaryDispatch.residentNames.join('、')
                              ? selectedExecutionPrimaryDispatch.subject : '',
                            selectedExecutionPrimaryDispatch.destination || '未提供目的地',
                            `${getTaipeiDocumentDateTime(selectedExecutionPrimaryDispatch.scheduledStartTime).time}–${getTaipeiDocumentDateTime(selectedExecutionPrimaryDispatch.scheduledEndTime).time}`,
                            selectedExecutionPrimaryDispatch.scheduledDate,
                          ].filter(Boolean).join(' · ')}</span>
                        </div>
                        <span>{selectedExecutionPrimaryDispatch.executionCount}/{selectedExecutionPrimaryDispatch.maxExecutionCount} 筆執行單</span>
                      </div>
                      <div className="execution-slot-list">
                        {Array.from({ length: selectedExecutionPrimaryDispatch.maxExecutionCount }, (_, index) => {
                          const slotNo = index + 1;
                          const existingLink = selectedExecutionPrimaryDispatch.executionLinks
                            .find((link) => Number(link.slotNo) === slotNo);
                          const canCreateSlot = selectedExecutionPrimaryDispatch.nextExecutionSlot === slotNo;
                          return <div className="execution-slot-row" key={slotNo}>
                            <strong>執行單號 {slotNo}</strong>
                            {existingLink ? <>
                              <span>{existingLink.executionNo} · {statusLabels[existingLink.status] || existingLink.status}</span>
                              <button className="trip-action-button" type="button" onClick={() => setExecutionDetailId(Number(existingLink.id))}>開啟內容</button>
                            </> : canCreateSlot ? <>
                              <span>尚未建立</span>
                              <button className="primary-action" type="button" disabled={creatingExecutionSlot !== null} onClick={() => submitExecution(slotNo)}>
                                {creatingExecutionSlot === slotNo ? '建立中…' : `建立執行單號 ${slotNo}`}
                              </button>
                            </> : <span>請先建立執行單號 1</span>}
                          </div>;
                        })}
                      </div>
                    </section>
                  </> : <p className="mileage-context form-field-wide">從執行單區塊選擇已派車單，系統會顯示該單的執行單號 1／2 建立狀態。</p>}
                </div>
              </section>}
              {selectedExecution ? (
                <div className="execution-detail-view">
                  <ExecutionPaperDetail execution={selectedExecution} vehicles={vehicles} persons={persons} dispatchCandidates={executionDispatchCandidates} canAddCarpool={canOperateFleet} canComplete={canExecuteTrips && ['assigned', 'in_progress'].includes(selectedExecution.status)} canVoid={canOperateFleet && (
                    selectedExecution.status === 'assigned'
                    || ((selectedExecution.legs || []).some((leg) => Number(leg.slotNo) === 2) && ['in_progress', 'completed'].includes(selectedExecution.status))
                  )} onCancel={() => { setExecutionDetailId(null); setDispatchError(''); setDispatchSuccess(''); }} onVoid={() => cancelExecution(selectedExecution)} onReopen={() => reopenExecution(selectedExecution)} onSaved={async (_record, action) => { await loadData({ quiet: true }); if (action === 'complete') setDispatchSuccess('\u57f7\u884c單已完成結案'); }} />
                </div>
              ) : (
                <section className="content-panel full-panel dispatch-assigned-panel execution-list-panel">
                  <div className="panel-heading"><div><p className="panel-kicker">EXECUTION RECORDS</p><h2>{'\u57f7\u884c\u55ae'} <span className="heading-count">{filteredExecutions.length}</span></h2><p>{'\u9078\u64c7\u5b8c\u6574\u5167\u5bb9\uff0c\u53ef\u67e5\u770b\u57f7\u884c\u8cc7\u6599\u3001\u56de\u586b\u7d19\u672c\u6578\u503c\u4e26\u5b8c\u6210\u7d50\u6848\u3002'}</p></div>
                    <div className="heading-actions execution-filters">
                      <RocDatePicker value={executionFilters.date} ariaLabel="依日期篩選執行單" onChange={(date) => setExecutionFilters((current) => ({ ...current, date }))} />
                      <select className="form-select" aria-label={'\u4f9d\u72c0\u614b\u7be9\u9078\u57f7\u884c\u55ae'} value={executionFilters.status} onChange={(event) => setExecutionFilters((current) => ({ ...current, status: event.target.value }))}><option value="">{'\u6240\u6709\u72c0\u614b'}</option><option value="assigned">{'\u5df2\u5b89\u6392'}</option><option value="in_progress">{'\u884c\u99db\u4e2d'}</option><option value="completed">{'\u5df2\u5b8c\u6210'}</option><option value="cancelled">{'\u5df2\u53d6\u6d88'}</option></select>
                      <select className="form-select" aria-label={'\u4f9d\u8eca\u8f1b\u7be9\u9078\u57f7\u884c\u55ae'} value={executionFilters.vehicleId} onChange={(event) => setExecutionFilters((current) => ({ ...current, vehicleId: event.target.value }))}><option value="">{'\u6240\u6709\u8eca\u8f1b'}</option>{vehicles.map((vehicle) => <option key={vehicle.id} value={String(vehicle.id)}>{vehicle.plate_no}</option>)}</select>
                      <select className="form-select" aria-label={'\u4f9d\u99d5\u99db\u7be9\u9078\u57f7\u884c\u55ae'} value={executionFilters.driverId} onChange={(event) => setExecutionFilters((current) => ({ ...current, driverId: event.target.value }))}><option value="">{'\u6240\u6709\u99d5\u99db'}</option>{persons.filter(isDriver).map((person) => <option key={person.id} value={String(person.id)}>{person.name}</option>)}</select>
                      <input className="form-control" placeholder={'\u57f7\u884c\u55ae\u865f\uff0f\u6d3e\u8eca\u55ae\u865f'} value={executionFilters.query} onChange={(event) => setExecutionFilters((current) => ({ ...current, query: event.target.value }))} />
                    </div>
                  </div>
                  {loading ? <div className="loading-lines"><span /><span /></div> : filteredExecutions.length ? <div className="execution-summary-list execution-list-table"><div className="table-responsive"><table className="data-table full-table">
                    <thead><tr><th>執行單</th><th>派車單</th><th>住民／事由</th><th>車號</th><th>駕駛</th><th>預計用車時間</th><th>地點</th><th>狀態</th><th>完整內容</th></tr></thead>
                    <tbody>{executionPage.items.map(({ execution, leg }) => {
                      const dispatchesForLeg = leg.dispatches || [];
                      const dispatchNumbers = [...new Set(dispatchesForLeg.flatMap((item) => [item.requestNo, ...(item.requestNumbers || [])]).filter(Boolean))];
                      const requestsForLeg = dispatchesForLeg.flatMap((item) => item.requests || []);
                      const names = [...new Set(requestsForLeg.map((request) => request.residentName).filter(Boolean))];
                      const reasons = [...new Set(requestsForLeg.map(getRequestBusinessReason).filter(Boolean))];
                      const location = getDispatchLocationDetails(dispatchesForLeg).map((item) => item.destination).join(' / ');
                      return <tr key={`${execution.id}-${leg.id}`}>
                        <td><strong className="primary-cell">{execution.executionNo}</strong></td>
                        <td>{dispatchNumbers.join(' / ') || '—'}</td>
                        <td>{names.join('、') || reasons.join('、') || '—'}</td>
                        <td>{leg.plateNo || '—'}</td>
                        <td>{leg.driverName || '—'}</td>
                        <td>{formatTaipeiInterval(leg.scheduledStartTime, leg.scheduledEndTime)}</td>
                        <td>{location || '—'}</td>
                        <td><StatusBadge status={execution.status} /></td>
                        <td><button className="primary-action execution-detail-button" type="button" onClick={() => { setExecutionDetailId(execution.id); }}>完整內容</button></td>
                      </tr>;
                    })}</tbody>
                  </table></div><Pagination page={executionPage.page} pageCount={executionPage.pageCount} total={executionRows.length} onChange={(page) => setListPages((current) => ({ ...current, executions: page }))} />{false && filteredExecutions.map((execution) => {
                    const legs = execution.legs || [];
                    const dispatchNumbers = [...new Set(legs.flatMap((leg) => (leg.dispatches || []).flatMap((item) => [item.requestNo, ...(item.requestNumbers || [])])).filter(Boolean))];
                    const orderedSlots = [...legs].sort((first, second) => Number(first.slotNo || (first.legType === 'return' ? 2 : 1)) - Number(second.slotNo || (second.legType === 'return' ? 2 : 1)));
                    const vehiclesAndDrivers = [...new Set(legs.map((leg) => Number(leg.slotNo) === 2 && !leg.assignmentConfirmed ? '\u5be6\u969b\u8eca\u865f\u8207\u99d5\u99db\u5c1a\u672a\u56de\u586b' : [leg.plateNo, leg.driverName].filter(Boolean).join(' / ')))];
                    return <article className="execution-summary-row" key={execution.id}>
                      <div className="execution-summary-primary"><small className="execution-summary-label">{'\u57f7\u884c\u55ae'}</small><strong>{execution.executionNo}</strong><span><b>{'\u6d3e\u8eca\u55ae'}</b> {dispatchNumbers.join(' / ') || '\u2014'}</span></div>
                      <div className="execution-summary-route"><small className="execution-summary-label">{'\u57f7\u884c\u55ae\u865f'}</small><div className="execution-summary-slot-list">{orderedSlots.map((leg) => {
                        const slotNo = leg.slotNo || (leg.legType === 'return' ? 2 : 1);
                        return <div className="execution-summary-slot-time" key={leg.id}>
                          <strong>{'\u57f7\u884c\u55ae\u865f'} {slotNo}</strong>
                          <span><b>{'\u9810\u5b9a\u6642\u9593'}</b> {formatTaipeiInterval(leg.scheduledStartTime, leg.scheduledEndTime)}</span>
                        </div>;
                      })}</div></div>
                      <div className="execution-summary-vehicle"><small className="execution-summary-label">{'\u8eca\u8f1b\uff0f\u99d5\u99db'}</small><strong>{vehiclesAndDrivers.join(' / ') || '\u672a\u6307\u5b9a\u8eca\u8f1b\uff0f\u99d5\u99db'}</strong><span>{execution.distance == null ? '\u5c1a\u672a\u56de\u586b\u91cc\u7a0b' : `${'\u5be6\u969b\u91cc\u7a0b'} ${Number(execution.distance).toLocaleString('zh-TW')} km`}</span></div>
                      <div className="execution-summary-status"><small className="execution-summary-label">{'\u72c0\u614b'}</small><StatusBadge status={execution.status} /></div>
                      <button className="primary-action execution-detail-button" type="button" onClick={() => { setExecutionDetailId(execution.id); }}>{'\u5b8c\u6574\u5167\u5bb9'}</button>
                    </article>;
                  })}</div> : <EmptyState title={executionFilters.query ? '\u627e\u4e0d\u5230\u7b26\u5408\u7684\u57f7\u884c\u55ae' : '\u76ee\u524d\u6c92\u6709\u57f7\u884c\u55ae'} message={executionFilters.query ? '\u8acb\u8abf\u6574\u641c\u5c0b\u689d\u4ef6\u3002' : '\u5efa\u7acb\u57f7\u884c\u55ae\u5f8c\uff0c\u884c\u7a0b\u8207\u7d19\u672c\u56de\u586b\u6703\u986f\u793a\u5728\u9019\u88e1\u3002'} />}
                </section>
              )}
            </>
          )}
          {activePage === 'trips' && (
            <section className="content-panel full-panel trip-record-panel">
              <div className="panel-heading"><div><p className="panel-kicker">COMPLETED TRIPS</p><h2>行駛紀錄表 <span className="heading-count">{filteredCompletedTrips.length}</span></h2></div></div>
              {loading ? <div className="loading-lines"><span /><span /></div> : filteredCompletedTrips.length ? (
                <div className="table-responsive"><table className="data-table full-table trip-record-table">
                  <thead><tr><th>執行單</th><th>車輛 / 駕駛</th><th>行程摘要</th><th>執行時間</th><th>里程</th><th>完整紙本欄位</th></tr></thead>
                  <tbody>{filteredCompletedTrips.flatMap((execution) => (execution.legs || []).map((leg) => {
                    const linked = leg.dispatches || [];
                    const requests = linked.flatMap((item) => item.requests || []);
                    const requestNumbers = [...new Set(linked.flatMap((item) => item.requestNumbers || [item.requestNo]).filter(Boolean))];
                    const route = [...new Set(linked.map((item) => item.destination).filter(Boolean))].join('；') || '—';
                    const purposes = [...new Set(requests.map(getRequestCategoryLabel).filter(Boolean))];
                    const distance = leg.startMileage != null && leg.endMileage != null ? Number(leg.endMileage) - Number(leg.startMileage) : null;
                    const mileageText = `${leg.startMileage == null ? '—' : Number(leg.startMileage).toLocaleString('zh-TW')} / ${leg.endMileage == null ? '—' : Number(leg.endMileage).toLocaleString('zh-TW')} km`;
                    return <tr key={`${execution.id}-${leg.id}`}>
                      <td><strong className="primary-cell">{execution.executionNo}</strong><span className="secondary-cell">派車單：{requestNumbers.join('、') || '—'}</span></td>
                      <td><strong className="primary-cell">{leg.plateNo || '—'}</strong><span className="secondary-cell">{leg.driverName || '—'}</span></td>
                      <td><strong className="primary-cell">{purposes.join(' / ') || '?'}</strong><span className="secondary-cell">{purposes.join('、') || '—'}</span></td>
                      <td>{formatDate(execution.startedAt)}<span className="secondary-cell">至 {formatDate(execution.completedAt)}</span></td>
                      <td>{mileageText}<span className="secondary-cell">距離：{distance == null ? '—' : `${distance.toLocaleString('zh-TW')} km`}</span></td>
                      <td><button className="trip-action-button trip-record-open-button" type="button" onClick={() => setSelectedTripRecord({ execution, leg })}><List size={14} />{'\u67e5\u770b\u5b8c\u6574\u5167\u5bb9'}</button><div className="trip-record-print-details print-only"><TripPaperTable execution={execution} leg={leg} /></div></td>
                    </tr>;
                  }))}</tbody>
                </table></div>
              ) : <EmptyState title={search ? '找不到符合的行駛紀錄' : '尚無已完成行程'} message={search ? '請換一組搜尋文字。' : '執行單完成後，系統會自動產生行駛紀錄。'} />}
              {selectedTripRecord && <TripRecordDialog execution={selectedTripRecord.execution} leg={selectedTripRecord.leg} onClose={() => setSelectedTripRecord(null)} />}
            </section>
          )}
          <footer className="page-footer"><span>公務車預約派遣管理</span><span>核心流程 · 預約 / 派車 / 行程</span></footer>
        </div>
      </main>
      {calendarOpen && (
        <div className="edit-dialog-backdrop calendar-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setCalendarOpen(false); }}>
          <section className="edit-dialog assigned-calendar-dialog" role="dialog" aria-modal="true" aria-labelledby="assigned-calendar-title">
            <div className="panel-heading">
              <div><p className="panel-kicker">DAILY DISPATCH</p><h2 id="assigned-calendar-title">當日派車安排</h2></div>
              <button className="icon-button" type="button" aria-label={"\u95dc\u9589\u5df2\u6d3e\u8eca\u65e5\u66c6"} onClick={() => setCalendarOpen(false)}><X size={18} /></button>
            </div>
            {calendarFiltersOpen && <div className="calendar-dialog-filters" id="calendar-dialog-filters" aria-label={"\u65e5\u66c6\u7be9\u9078\u689d\u4ef6"}>
              <label><span>{"\u6d3e\u8eca\u55ae"}</span><input className="form-control" value={calendarFilters.requestNo} onChange={(event) => setCalendarFilters((current) => ({ ...current, requestNo: event.target.value }))} placeholder={"\u8f38\u5165\u6d3e\u8eca\u55ae\u865f"} /></label>
              <label><span>{"\u55ae\u4f4d"}</span><select className="form-select" value={calendarFilters.unit} onChange={(event) => setCalendarFilters((current) => ({ ...current, unit: event.target.value }))}><option value="">{"\u5168\u90e8\u55ae\u4f4d"}</option>{[...new Set(requests.map((request) => request.unit_name || request.unitName).filter(Boolean))].sort().map((unit) => <option key={unit} value={unit}>{unit}</option>)}</select></label>
              <label><span>{"\u8eca\u8f1b"}</span><select className="form-select" value={calendarFilters.vehicleId} onChange={(event) => setCalendarFilters((current) => ({ ...current, vehicleId: event.target.value }))}><option value="">{"\u5168\u90e8\u8eca\u8f1b"}</option>{vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plateNo || vehicle.plate_no}</option>)}</select></label>
              <button type="button" className="request-filter-reset" onClick={() => setCalendarFilters({ requestNo: '', unit: '', vehicleId: ''})}>{"\u6e05\u9664\u7be9\u9078"}</button>
            </div>}
            <div className="calendar-toolbar calendar-dialog-toolbar">
              <div className="calendar-date-navigation">
                <button className="calendar-nav-button" type="button" aria-label={"\u524d\u4e00\u5929"} onClick={() => setCalendarDate((current) => addCalendarDays(current, -1))}><ChevronLeft size={18} /></button>
                <button className="calendar-today-button" type="button" onClick={() => setCalendarDate(new Date())}>{"\u4eca\u5929"}</button>
                <button className="calendar-nav-button" type="button" aria-label={"\u5f8c\u4e00\u5929"} onClick={() => setCalendarDate((current) => addCalendarDays(current, 1))}><ChevronRight size={18} /></button>
                <strong>{calendarPeriodLabel}</strong>
              </div>
              <button className={`calendar-filter-toggle ${calendarFiltersOpen ? 'selected' : ''}`} type="button" aria-expanded={calendarFiltersOpen} aria-controls="calendar-dialog-filters" onClick={() => setCalendarFiltersOpen((open) => !open)}><Filter size={15} />篩選</button>
            </div>
            {loading ? <div className="loading-lines"><span /><span /></div> : calendarDispatches.length ? (
              <div className="calendar-summary-table" role="table" aria-label="當日派車摘要">
                <div className="calendar-summary-head" role="row">
                  {['日期', '時間', '住民／事由', '單位', '駕駛', '車輛', '地點'].map((label) => <span role="columnheader" key={label}>{label}</span>)}
                </div>
                <div className="calendar-summary-body" role="rowgroup">
                  {calendarDispatches.map((dispatch) => {
                    const request = requestsById.get(Number(dispatch.requestId));
                    const start = getTaipeiDocumentDateTime(dispatch.scheduledStartTime);
                    const end = getTaipeiDocumentDateTime(dispatch.scheduledEndTime);
                    const resident = request?.residentName || request?.resident_name;
                    const reason = getRequestBusinessReason(request);
                    const residentOrReason = resident ? `住民：${resident}` : (reason || '—');
                    const destination = request?.destination || '未提供地點';
                    const route = destination;
                    const dateLabel = formatRocDateSlash(start.date);
                    const timeLabel = [start.time, end.time].filter(Boolean).join('–') || '未設定';
                    const openDetails = () => setSelectedCalendarDispatch(dispatch);
                    return <div className="calendar-summary-row" role="row" tabIndex={0} key={dispatch.id} onClick={openDetails} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openDetails(); } }} aria-label={`查看完整內容：${dateLabel} ${timeLabel}`}>
                      {[dateLabel, timeLabel, residentOrReason, request?.unit_name || request?.unitName || '—', dispatch.driverName || dispatch.driver_name || '未指定', dispatch.plate_no || dispatch.plateNo || '未指定', route].map((value, index) => <span role="cell" key={index}>{value}</span>)}
                    </div>;
                  })}
                </div>
              </div>
            ) : <EmptyState title={"\u6b64\u65e5\u671f\u6c92\u6709\u6d3e\u8eca\u5b89\u6392"} message={"\u53ef\u5207\u63db\u65e5\u671f\uff0c\u6216\u8abf\u6574\u6d3e\u8eca\u55ae\u3001\u55ae\u4f4d\u8207\u8eca\u8f1b\u7be9\u9078\u689d\u4ef6\u3002"} />}
          </section>
        </div>
      )}
      {selectedCalendarDispatch && (
        <div className={`edit-dialog-backdrop ${calendarOpen ? 'calendar-event-detail-backdrop' : ''}`} onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedCalendarDispatch(null); }}>
          <section className="edit-dialog schedule-event-dialog" role="dialog" aria-modal="true" aria-labelledby="schedule-event-title">
            {(() => {
              const dispatch = selectedCalendarDispatch;
              const request = requestsById.get(Number(dispatch.requestId));
              const status = dispatch.tripStatus || dispatch.dispatchStatus;
              const overtimeRecords = dispatch.overtimeRecords || [];
              const dispatchLocations = getDispatchLocationDetails((dispatch.legs || [])
                .filter((leg) => leg.legType === 'outbound')
                .map((leg) => ({ ...leg, destinationChangeReason: dispatch.destinationChangeReason || leg.destinationChangeReason })));
              const destination = uniqueJoined(dispatchLocations.map((location) => location.destination)) || request?.destination || '未提供';
              const destinationChangeReason = uniqueJoined(dispatchLocations.map((location) => location.destinationChangeReason)) || dispatch.destinationChangeReason || '';
              const resident = request?.residentName || request?.resident_name;
              const reason = getRequestBusinessReason(request);
              return <>
                <div className="panel-heading">
                  <div className="schedule-event-heading"><div><p className="panel-kicker">DISPATCH DETAILS</p><div className="schedule-event-title-line"><h2 id="schedule-event-title">{dispatch.request_no || `\u6d3e\u8eca\u55ae #${dispatch.id}`}</h2><StatusBadge status={status} /></div></div></div>
                  <button className="icon-button" type="button" title="關閉" aria-label="關閉派車詳情" onClick={() => setSelectedCalendarDispatch(null)}><X size={16} /></button>
                </div>
                <div className="schedule-event-detail-grid">
                  <div><span>車輛</span><strong>{dispatch.plate_no || '未指定'}</strong></div>
                  <div><span>駕駛</span><strong>{dispatch.driver_name || '未指定'}</strong></div>
                  <div><span>駕駛加班紀錄／執行單</span><strong>{overtimeRecords.length ? overtimeRecords.map((record) => `${record.executionNo || '—'} · ${record.driverName || '—'} · ${record.hours} 小時 · ${record.startTime}–${record.endTime} · ${driverRecordStatusLabels[record.status] || record.status}`).join('；') : '—'}</strong></div>
                  <div><span>預計用車時間</span><strong>{calendarDateLabel(dispatch.scheduledStartTime, { year: 'numeric' })} {calendarTimeLabel(dispatch.scheduledStartTime)} – {calendarDateLabel(dispatch.scheduledEndTime, { year: 'numeric' })} {calendarTimeLabel(dispatch.scheduledEndTime)}</strong></div>
                  <div><span>目的地</span><strong>{destination}{destinationChangeReason && ` 異動原因：${destinationChangeReason}`}</strong></div>
                  <div><span>類別</span><strong>{getRequestCategoryLabel(request) || '未提供'}</strong></div>
                  <div><span>單位</span><strong>{request?.unit_name || request?.unitName || '未提供'}</strong></div>
                  <div><span>住民</span><strong>{resident || '—'}</strong></div>
                  <div><span>事由</span><strong>{reason || '—'}</strong></div>
                  <div><span>住民案號</span><strong>{request?.caseNo || request?.case_no || '—'}</strong></div>
                  <div><span>申請人</span><strong>{request?.requesterName || request?.requester_name || request?.created_by_name || '—'}</strong></div>
                  <div><span>醫療院所</span><strong>{request?.medicalInstitutionName || request?.medical_institution_name || '—'}</strong></div>
                  <div><span>費用類別</span><strong>{({ public: '公費', private: '自費' })[request?.paymentType || request?.payment_type] || '—'}</strong></div>
                  <div><span>自駕駕駛</span><strong>{request?.selfDriveDriverName || request?.self_drive_driver_name || '—'}</strong></div>
                  <div><span>需求車種</span><strong>{request?.requestedVehicleType || request?.requested_vehicle_type || '—'}</strong></div>
                  {request?.hasInfectiousDisease !== undefined || request?.has_infectious_disease !== undefined ? <div><span>傳染病</span><strong>{request?.hasInfectiousDisease || request?.has_infectious_disease ? '是' : '否'}</strong></div> : null}
                  <div><span>派車單備註</span><strong>{request?.notes || '—'}</strong></div>
                </div>
              </>;
            })()}
          </section>
        </div>
      )}
      {assigningRequestId && (() => {
        const request = pendingDispatchRequests.find((item) => Number(item.id) === Number(assigningRequestId));
        if (!request) return null;
        return <div className="edit-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setAssigningRequestId(null); }}>
          <section className="edit-dialog pending-assignment-dialog" role="dialog" aria-modal="true" aria-label={"\u5b89\u6392\u6d3e\u8eca"}>
            <div className="panel-heading"><div><p className="panel-kicker">DISPATCH ASSIGNMENT</p><h2>{"\u5b89\u6392\u6d3e\u8eca"} <span className="heading-count">{request.requestNo}</span></h2></div><button className="icon-button" type="button" aria-label={"\u95dc\u9589\u5b89\u6392\u6d3e\u8eca"} onClick={() => setAssigningRequestId(null)}><X size={16} /></button></div>
            <div className="pending-assignment-form-shell">{renderPendingDispatchRequest(request)}</div>
          </section>
        </div>;
      })()}
      {dateChangeRequest && (
        <div className="edit-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !savingDateChange) setDateChangeRequest(null); }}>
          <section className="edit-dialog" role="dialog" aria-modal="true" aria-labelledby="request-date-change-title">
            <div className="panel-heading">
              <div><p className="panel-kicker">PENDING DISPATCH ORDER</p><h2 id="request-date-change-title">更改用車日期 <span className="heading-count">{dateChangeRequest.requestNo}</span></h2></div>
              <button className="icon-button" type="button" aria-label="關閉更改用車日期" onClick={() => setDateChangeRequest(null)} disabled={savingDateChange}><X size={16} /></button>
            </div>
            {dateChangeError && <div className="form-error" role="alert"><CircleAlert size={16} />{dateChangeError}</div>}
            <form className="edit-form" onSubmit={submitRequestDateChange}>
              <div className="edit-form-grid">
                <div className="form-field"><span className="field-label">原申請對象</span><div className="assignment-driver-note">{dateChangeRequest.residentName || dateChangeRequest.resident_name || dateChangeRequest.requester_name || dateChangeRequest.requesterName || '依原申請內容'}</div></div>
                <label className="form-field"><span className="field-label">調整後用車日期 <b>*</b></span><RocDatePicker value={dateChangeValue} ariaLabel="調整後用車日期" onChange={setDateChangeValue} required /></label>
              </div>
              <div className="edit-dialog-footer">
                <span>只調整日期並保留各趟時間；申請對象及其他內容不變，原紙本不必重印。</span>
                <div className="inline-form-actions">
                  <button className="trip-action-button return-action" type="button" onClick={() => setDateChangeRequest(null)} disabled={savingDateChange}>取消</button>
                  <button className="primary-action" type="submit" disabled={savingDateChange || !dateChangeValue}><CalendarDays size={15} />{savingDateChange ? '儲存中…' : '儲存日期'}</button>
                </div>
              </div>
            </form>
          </section>
        </div>
      )}
      {masterListDetail && <MasterListDialog title={masterListTitles[masterListDetail]} search={search} onSearch={(event) => setSearch(event.target.value)} onClose={() => setMasterListDetail('')}>
        {!masterListCounts[masterListDetail] ? <EmptyState title="沒有符合的資料" message="請調整搜尋文字或返回基礎資料。" /> : <>
          {masterListDetail === 'units' && filteredUnits.map((unit) => <article className="master-detail-item" key={unit.id}><div><strong>{unit.name}</strong><span>{unit.status === 'active' ? '啟用' : '停用'}</span></div><div className="master-actions"><button className="master-action-button" type="button" onClick={() => openEntityEditor('unit', unit)}><Pencil size={14} /><span>編輯</span></button><button className="master-action-button" type="button" onClick={() => toggleEntityStatus('unit', unit)}><Power size={14} /><span>{unit.status === 'disabled' ? '啟用' : '停用'}</span></button></div></article>)}
          {masterListDetail === 'persons' && filteredPersons.map((person) => <article className="master-detail-item" key={person.id}><div><strong>{person.name}</strong><span>{isDriver(person) ? '駕駛角色' : '一般人員'} · {person.status === 'active' ? '啟用' : '停用'}</span></div><div className="master-actions"><button className="master-action-button" type="button" onClick={() => openEntityEditor('person', person)}><Pencil size={14} /><span>編輯</span></button><button className="master-action-button" type="button" onClick={() => toggleEntityStatus('person', person)}><Power size={14} /><span>{person.status === 'disabled' ? '啟用' : '停用'}</span></button></div></article>)}
          {masterListDetail === 'vehicles' && filteredVehicles.map((vehicle) => <article className="master-detail-item" key={vehicle.id}><div><strong>{vehicle.plate_no}</strong><span>{vehicleTypeOptions.includes(vehicle.vehicle_type) ? vehicle.vehicle_type : '待重新分類'} · {vehicle.seats} 人 · {statusLabels[vehicle.status] || vehicle.status}</span></div><div className="master-actions"><button className="master-action-button" type="button" onClick={() => openEntityEditor('vehicle', vehicle)}><Pencil size={14} /><span>編輯</span></button><button className="master-action-button" type="button" onClick={() => toggleEntityStatus('vehicle', vehicle)}><Power size={14} /><span>{vehicle.status === 'disabled' ? '啟用' : '停用'}</span></button></div></article>)}
          {masterListDetail === 'institutions' && filteredInstitutions.map((institution) => <article className="master-detail-item" key={institution.id}><div><strong>{institution.name}</strong><span>{institution.status === 'active' ? '啟用' : '停用'}</span></div><div className="master-actions"><button className="master-action-button" type="button" onClick={() => openEntityEditor('medical-institution', institution)}><Pencil size={14} /><span>編輯</span></button><button className="master-action-button" type="button" onClick={() => toggleInstitutionStatus(institution)}><Power size={14} /><span>{institution.status === 'disabled' ? '啟用' : '停用'}</span></button></div></article>)}
          {masterListDetail === 'roles' && filteredRoles.map((role) => <article className="master-detail-item" key={role.id}><div><strong>{role.name}</strong><span>{role.description || role.code}</span></div></article>)}
          {masterListDetail === 'accounts' && filteredAccounts.map((account) => <article className="master-detail-item" key={account.id}><div><strong>{account.username}</strong><span>{account.email} · {account.role_name || '未指派角色'} · {account.person_name || '未綁定人員'} · {account.status === 'active' ? '啟用' : '停用'}</span></div><div className="master-actions"><button className="master-action-button" type="button" onClick={() => openEntityEditor('account', account)}><Pencil size={14} /><span>編輯</span></button><button className="master-action-button" type="button" onClick={() => toggleEntityStatus('account', account)}><Power size={14} /><span>{account.status === 'disabled' ? '啟用' : '停用'}</span></button></div></article>)}
        </>}
      </MasterListDialog>}
      {passwordChangeOpen && (
        <div className="edit-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closePasswordChange(); }}>
          <section className="edit-dialog password-change-dialog" role="dialog" aria-modal="true" aria-labelledby="password-change-title">
            <div className="panel-heading">
              <div><p className="panel-kicker">ACCOUNT SECURITY</p><h2 id="password-change-title">更改密碼</h2></div>
              <button className="icon-button" type="button" title="關閉" aria-label="關閉更改密碼視窗" onClick={closePasswordChange} disabled={savingPasswordChange}><X size={16} /></button>
            </div>
            {passwordChangeMessage.error && <div className="form-error" role="alert"><CircleAlert size={16} />{passwordChangeMessage.error}</div>}
            {passwordChangeMessage.success && <div className="success-bar" role="status"><Check size={16} />{passwordChangeMessage.success}</div>}
            <form className="edit-form" onSubmit={submitPasswordChange}>
              <div className="edit-form-grid password-change-fields">
                <label className="form-field"><span className="field-label">目前密碼 <b>*</b></span><input className="form-control" type="password" autoComplete="current-password" value={passwordChangeForm.currentPassword} onChange={(event) => setPasswordChangeForm((current) => ({ ...current, currentPassword: event.target.value }))} required disabled={savingPasswordChange} /></label>
                <label className="form-field"><span className="field-label">新密碼（8–128 個字元） <b>*</b></span><input className="form-control" type="password" autoComplete="new-password" value={passwordChangeForm.newPassword} onChange={(event) => setPasswordChangeForm((current) => ({ ...current, newPassword: event.target.value }))} minLength="8" maxLength="128" required disabled={savingPasswordChange} /></label>
                <label className="form-field"><span className="field-label">確認新密碼 <b>*</b></span><input className="form-control" type="password" autoComplete="new-password" value={passwordChangeForm.confirmPassword} onChange={(event) => setPasswordChangeForm((current) => ({ ...current, confirmPassword: event.target.value }))} minLength="8" maxLength="128" required disabled={savingPasswordChange} /></label>
              </div>
              <div className="edit-dialog-footer"><span>更新後其他裝置需要重新登入。</span><div className="inline-form-actions"><button className="trip-action-button return-action" type="button" onClick={closePasswordChange} disabled={savingPasswordChange}>取消</button><button className="primary-action" type="submit" disabled={savingPasswordChange}><KeyRound size={15} />{savingPasswordChange ? '更新中…' : '更新密碼'}</button></div></div>
            </form>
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
                {editingRecord.type === 'person' && <>
                  <label className="form-field"><span className="field-label">姓名 <b>*</b></span><input className="form-control" value={entityForm.name || ''} onChange={(event) => setEntityForm((current) => ({ ...current, name: event.target.value }))} maxLength="80" required /></label>
                </>}
                {editingRecord.type === 'medical-institution' && <label className="form-field"><span className="field-label">院所名稱 <b>*</b></span><input className="form-control" value={entityForm.name || ''} onChange={(event) => setEntityForm((current) => ({ ...current, name: event.target.value }))} maxLength="120" required /></label>}
                {editingRecord.type === 'vehicle' && <>
                  <label className="form-field"><span className="field-label">車牌號碼 <b>*</b></span><input className="form-control" value={entityForm.plateNo || ''} onChange={(event) => setEntityForm((current) => ({ ...current, plateNo: event.target.value }))} maxLength="20" required /></label>
                  <label className="form-field"><span className="field-label">車種 <b>*</b></span><select className="form-select" value={entityForm.vehicleType || ''} onChange={(event) => setEntityForm((current) => ({ ...current, vehicleType: event.target.value }))} required><option value="">請重新分類車種</option>{vehicleTypeOptions.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
                  <label className="form-field"><span className="field-label">座位數 <b>*</b></span><input className="form-control" type="number" min="1" max="100" value={entityForm.seats || ''} onChange={(event) => setEntityForm((current) => ({ ...current, seats: event.target.value }))} required /></label>
                  <label className="form-field"><span className="field-label">車輛狀態 <b>*</b></span><select className="form-select" value={entityForm.status || 'available'} onChange={(event) => setEntityForm((current) => ({ ...current, status: event.target.value }))} required>{vehicleStatusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                </>}
                {editingRecord.type === 'account' && <>
                  <label className="form-field"><span className="field-label">帳號 <b>*</b></span><input className="form-control" value={entityForm.username || ''} onChange={(event) => setEntityForm((current) => ({ ...current, username: event.target.value }))} maxLength="60" required /></label>
                  <label className="form-field"><span className="field-label">電子郵件 <b>*</b></span><input className="form-control" type="email" value={entityForm.email || ''} onChange={(event) => setEntityForm((current) => ({ ...current, email: event.target.value }))} maxLength="120" required /></label>
                  <label className="form-field"><span className="field-label">新密碼（至少 8 個字元；留空則不變更）</span><input className="form-control" type="password" autoComplete="new-password" value={entityForm.password || ''} onChange={(event) => setEntityForm((current) => ({ ...current, password: event.target.value }))} minLength="8" maxLength="128" /></label>
                  <fieldset className="form-field"><legend className="field-label">角色 <b>*</b></legend><div className="master-options">{roles.map((role) => <label className="check-option" key={role.id}><input type="checkbox" checked={(entityForm.roleIds || []).includes(String(role.id))} onChange={(event) => setEntityForm((current) => ({ ...current, roleIds: event.target.checked ? [...(current.roleIds || []), String(role.id)] : (current.roleIds || []).filter((id) => id !== String(role.id)) }))} /><span>{role.name}</span></label>)}</div></fieldset>
                  <label className="form-field"><span className="field-label">關聯人員</span><select className="form-select" value={entityForm.personId || ''} onChange={(event) => setEntityForm((current) => ({ ...current, personId: event.target.value }))}><option value="">請選擇人員</option>{activePersons.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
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
