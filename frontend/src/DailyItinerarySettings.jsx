import { useEffect, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { TimeInput } from './TimeInput.jsx';

const tripTypes = [
  { type: 'pickup', label: '接日照', defaultStart: '08:00', defaultEnd: '09:00' },
  { type: 'dropoff', label: '送日照', defaultStart: '15:30', defaultEnd: '17:00' },
];
const slotNumbers = [1, 2];
const templateKey = (type, slotNo) => `${type}-${slotNo}`;

function normalizeTemplate(template) {
  return {
    ...template,
    vehicleId: template.vehicleId == null ? '' : String(template.vehicleId),
    driverPersonId: template.driverPersonId == null ? '' : String(template.driverPersonId),
  };
}

function getTaipeiDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const part = (type) => parts.find((item) => item.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function getMonthParams(date) {
  return { year: date.getFullYear(), month: date.getMonth() + 1 };
}

function dateLabel(date) {
  const [, year, month, day] = date.match(/^(\d{4})-(\d{2})-(\d{2})$/) || [];
  return year ? `${Number(year) - 1911}年${Number(month)}月${Number(day)}日` : date;
}

export default function DailyItinerarySettings({ vehicles, drivers, onSaved, onBack }) {
  const today = getTaipeiDate();
  const [month, setMonth] = useState(() => new Date(`${today.slice(0, 7)}-01T00:00:00`));
  const [form, setForm] = useState(() => ({
    tripType: 'pickup',
    scheduledStartTime: '08:00',
    scheduledEndTime: '09:00',
    vehicleId: '',
    driverPersonId: '',
  }));
  const [editingSlotNo, setEditingSlotNo] = useState(null);
  const [savedTemplates, setSavedTemplates] = useState({});
  const [calendar, setCalendar] = useState([]);
  const [calendarSyncedAt, setCalendarSyncedAt] = useState('');
  const [calendarWarning, setCalendarWarning] = useState('');
  const [templatesConfigured, setTemplatesConfigured] = useState(false);
  const [loadingTemplates, setLoadingTemplates] = useState(true);
  const [loadingCalendar, setLoadingCalendar] = useState(false);
  const [dispatchingMonth, setDispatchingMonth] = useState(false);
  const [savingType, setSavingType] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function loadCalendar(refresh = false) {
    setLoadingCalendar(true);
    try {
      const { year, month: monthNumber } = getMonthParams(month);
      const response = await fetch(`/api/daily-itineraries?year=${year}&month=${monthNumber}${refresh ? '&refreshCalendar=true' : ''}`);
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '讀取辦公日曆失敗。');
      setCalendar(result.calendar || []);
      setCalendarSyncedAt(result.calendarSyncedAt || '');
      setTemplatesConfigured(Boolean(result.templatesConfigured));
      setCalendarWarning(result.calendarWarning || (!result.templatesConfigured ? '接日照與送日照各兩筆設定尚未完成，或同類型車輛重複，因此不會產生固定派車單。' : ''));
    } catch (failure) {
      setCalendarWarning(failure.message || '讀取辦公日曆失敗。');
    } finally {
      setLoadingCalendar(false);
    }
  }

  async function dispatchMonth() {
    setError('');
    setSuccess('');
    setDispatchingMonth(true);
    try {
      const { year, month: monthNumber } = getMonthParams(month);
      const response = await fetch('/api/daily-itineraries/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year, month: monthNumber }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '派發每日固定行程失敗。');
      setTemplatesConfigured(Boolean(result.templatesConfigured));
      setCalendarWarning(result.calendarWarning || (!result.templatesConfigured ? '接日照與送日照各兩筆設定尚未完成，或同類型車輛重複，因此不會產生固定派車單。' : ''));
      if (!result.templatesConfigured) return;
      const createdCount = Number(result.createdDispatchCount || 0);
      const removedCount = Number(result.removedDispatchCount || 0);
      const monthLabel = `${year - 1911}年${monthNumber}月`;
      setSuccess(createdCount || removedCount
        ? `已處理${monthLabel}固定行程：新增 ${createdCount} 張派車單${removedCount ? `，移除放假日未執行派車 ${removedCount} 張` : ''}。`
        : `${monthLabel}沒有新增固定行程派車單，可能已派發或該月沒有剩餘上班日。`);
      if (createdCount > 0 || removedCount > 0) await onSaved?.();
      await loadCalendar();
    } catch (failure) {
      setError(failure.message || '派發每日固定行程失敗。');
    } finally {
      setDispatchingMonth(false);
    }
  }

  useEffect(() => {
    let active = true;
    setLoadingTemplates(true);
    fetch('/api/daily-itinerary-templates')
      .then(async (response) => {
        const result = await response.json().catch(() => []);
        if (!response.ok) throw new Error(result.message || '讀取每日固定行程設定失敗。');
        if (!active) return;
        const loaded = Object.fromEntries(result.map((template) => [
          templateKey(template.tripType, Number(template.slotNo)),
          normalizeTemplate(template),
        ]));
        setSavedTemplates(loaded);
      })
      .catch((failure) => { if (active) setError(failure.message || '讀取每日固定行程設定失敗。'); })
      .finally(() => { if (active) setLoadingTemplates(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    loadCalendar();
  }, [month]);

  async function saveTemplate(event) {
    event.preventDefault();
    const type = form.tripType;
    const typeLabel = tripTypes.find((item) => item.type === type)?.label;
    const slotNo = editingSlotNo ?? slotNumbers.find((number) => {
      const saved = savedTemplates[templateKey(type, number)];
      return !saved?.vehicleId || !saved?.driverPersonId;
    });
    if (!slotNo) {
      setError(`${typeLabel}的兩筆設定都已完成，請從下方清單選擇要修改的項目。`);
      return;
    }
    const key = templateKey(type, slotNo);
    setError('');
    setSuccess('');
    setSavingType('saving');
    try {
      const response = await fetch(`/api/daily-itinerary-templates/${type}/${slotNo}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '儲存每日固定行程設定失敗。');
      const saved = normalizeTemplate(result);
      setSavedTemplates((current) => ({ ...current, [key]: saved }));
      setEditingSlotNo(null);
      setForm((current) => ({ ...current, vehicleId: '', driverPersonId: '' }));
      setSuccess(`${typeLabel}設定已儲存並列在下方清單。`);
      await onSaved?.();
      await loadCalendar();
    } catch (failure) {
      setError(failure.message || '儲存每日固定行程設定失敗。');
    } finally {
      setSavingType('');
    }
  }

  async function toggleWorkday(day) {
    setError('');
    setSuccess('');
    const nextWorkday = !day.isWorkday;
    const restoreOfficial = nextWorkday === day.officialIsWorkday;
    try {
      const response = await fetch(`/api/daily-itinerary-calendar/${day.date}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          isWorkday: restoreOfficial ? null : nextWorkday,
          note: restoreOfficial ? '' : '管理者人工調整',
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '調整辦公日失敗。');
      setSuccess(`${dateLabel(day.date)}已更新；未執行的固定派車單會依新上班日狀態調整。`);
      await onSaved?.();
      await loadCalendar();
    } catch (failure) {
      setError(failure.message || '調整辦公日失敗。');
    }
  }

  function eligibleVehicles() {
    const type = form.tripType;
    const otherVehicleIds = slotNumbers
      .filter((slotNo) => slotNo !== editingSlotNo)
      .map((slotNo) => Number(savedTemplates[templateKey(type, slotNo)]?.vehicleId))
      .filter(Boolean);
    const currentVehicleId = editingSlotNo
      ? Number(savedTemplates[templateKey(type, editingSlotNo)]?.vehicleId)
      : 0;
    return vehicles.filter((vehicle) => (
      ['1+12人座中巴', '2+8人座中巴'].includes(vehicle.vehicle_type || vehicle.vehicleType)
      && (vehicle.status === 'available' || currentVehicleId === Number(vehicle.id))
      && !otherVehicleIds.includes(Number(vehicle.id))
    ));
  }

  const savedTemplateRows = tripTypes.flatMap(({ type, label }) => slotNumbers.map((slotNo) => {
    const saved = savedTemplates[templateKey(type, slotNo)];
    if (!saved?.vehicleId || !saved?.driverPersonId) return null;
    const vehicle = vehicles.find((item) => Number(item.id) === Number(saved?.vehicleId));
    const driver = drivers.find((item) => Number(item.id) === Number(saved?.driverPersonId));
    return {
      key: templateKey(type, slotNo),
      label: `${label}（${slotNo}）`,
      saved,
      summary: `${saved.scheduledStartTime || '—'}–${saved.scheduledEndTime || '—'} · ${vehicle?.plate_no || vehicle?.plateNo || saved.vehiclePlateNo || '車輛未設定'} · ${driver?.name || saved.driverName || '駕駛未設定'}`,
    };
  })).filter(Boolean);

  return <section className="content-panel master-panel daily-itinerary-settings">
    <button className="master-data-2-back" type="button" onClick={onBack}><ChevronLeft size={16} />返回基礎資料設定2</button>
    <div className="panel-heading">
      <div><p className="panel-kicker">DAILY FIXED ITINERARY</p><h2>每日固定行程</h2><p>用同一個表單逐筆設定接日照或送日照。接、送各完成兩筆後，請選擇月份並手動派發固定行程派車單。</p></div>
      <span className="panel-icon"><CalendarDays size={18} /></span>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {success && <div className="success-bar" role="status">{success}</div>}
    {loadingTemplates ? <div className="loading-lines"><span /><span /></div> : <>
      <form className="daily-itinerary-template" onSubmit={saveTemplate}>
        <h3>{editingSlotNo ? '修改行程設定' : '新增行程設定'}</h3>
        <div className="form-grid">
          <label className="form-field"><span className="field-label">行程類型 <b>*</b></span><select className="form-select" value={form.tripType} onChange={(event) => {
            const type = event.target.value;
            const defaults = tripTypes.find((item) => item.type === type);
            setEditingSlotNo(null);
            setForm((current) => ({ ...current, tripType: type, scheduledStartTime: defaults.defaultStart, scheduledEndTime: defaults.defaultEnd, vehicleId: '', driverPersonId: '' }));
          }}><option value="pickup">接日照</option><option value="dropoff">送日照</option></select></label>
          <label className="form-field"><span className="field-label">預計開始時間 <b>*</b></span><TimeInput value={form.scheduledStartTime} required onChange={(scheduledStartTime) => setForm((current) => ({ ...current, scheduledStartTime }))} /></label>
          <label className="form-field"><span className="field-label">預計結束時間 <b>*</b></span><TimeInput value={form.scheduledEndTime} required onChange={(scheduledEndTime) => setForm((current) => ({ ...current, scheduledEndTime }))} /></label>
          <label className="form-field"><span className="field-label">車號 <b>*</b></span><select className="form-select" value={form.vehicleId} onChange={(event) => setForm((current) => ({ ...current, vehicleId: event.target.value }))} required><option value="">選擇中巴</option>{eligibleVehicles().map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate_no || vehicle.plateNo}</option>)}</select></label>
          <label className="form-field"><span className="field-label">駕駛 <b>*</b></span><select className="form-select" value={form.driverPersonId} onChange={(event) => setForm((current) => ({ ...current, driverPersonId: event.target.value }))} required><option value="">選擇駕駛</option>{drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}</select></label>
        </div>
        <div className="daily-itinerary-form-actions">
          <button className="primary-action" type="submit" disabled={savingType === 'saving'}><Plus size={15} />{savingType === 'saving' ? '儲存中…' : editingSlotNo ? '儲存修改' : '新增設定'}</button>
          {editingSlotNo && <button className="trip-action-button" type="button" onClick={() => {
            const defaults = tripTypes.find((item) => item.type === form.tripType);
            setEditingSlotNo(null);
            setForm({ tripType: form.tripType, scheduledStartTime: defaults.defaultStart, scheduledEndTime: defaults.defaultEnd, vehicleId: '', driverPersonId: '' });
          }}>取消修改</button>}
        </div>
      </form>
      <section className="daily-itinerary-saved-settings" aria-labelledby="daily-itinerary-saved-title">
        <h3 id="daily-itinerary-saved-title">已儲存設定（{savedTemplateRows.length}／4）</h3>
        <p>接日照與送日照各最多兩筆；同一行程類型需使用不同車輛。</p>
        <div className="daily-itinerary-saved-list">
          {!savedTemplateRows.length && <p className="daily-itinerary-empty-list">尚未儲存行程設定。</p>}
          {savedTemplateRows.map(({ key, label, saved, summary }) => <div className="daily-itinerary-saved-row" key={key}>
            <strong>{label}</strong>
            <span>{summary}</span>
            <button className="trip-action-button" type="button" onClick={() => {
              setEditingSlotNo(Number(saved.slotNo));
              setForm({
                tripType: saved.tripType,
                scheduledStartTime: saved.scheduledStartTime,
                scheduledEndTime: saved.scheduledEndTime,
                vehicleId: String(saved.vehicleId),
                driverPersonId: String(saved.driverPersonId),
              });
              setError('');
              setSuccess('');
            }}>修改</button>
          </div>)}
        </div>
      </section>
    </>}
    <details className="daily-itinerary-calendar-settings">
      <summary>檢視／調整行政院人事總處辦公日曆</summary>
      {calendarWarning && <p className="form-notice" role="status">{calendarWarning}</p>}
      <p className="secondary-cell">切換月份只會檢視辦公日曆，不會自動派車。建議於月底最後一個工作日選取下個月，再按「派本月固定行程派車單」。</p>
      <div className="daily-itinerary-calendar-heading">
        <button className="icon-button" type="button" aria-label="上個月" disabled={dispatchingMonth} onClick={() => setMonth((current) => new Date(current.getFullYear(), current.getMonth() - 1, 1))}><ChevronLeft size={16} /></button>
        <strong>{month.getFullYear() - 1911}年{month.getMonth() + 1}月</strong>
        <button className="icon-button" type="button" aria-label="下個月" disabled={dispatchingMonth} onClick={() => setMonth((current) => new Date(current.getFullYear(), current.getMonth() + 1, 1))}><ChevronRight size={16} /></button>
        <button className="primary-action" type="button" onClick={dispatchMonth} disabled={!templatesConfigured || loadingCalendar || dispatchingMonth}><CalendarDays size={14} />{dispatchingMonth ? '派車中…' : '派本月固定行程派車單'}</button>
        <button className="trip-action-button" type="button" onClick={() => loadCalendar(true)} disabled={loadingCalendar || dispatchingMonth}><RefreshCw size={14} />更新辦公日曆</button>
      </div>
      {calendarSyncedAt && <p className="secondary-cell">日曆最近同步：{new Date(calendarSyncedAt).toLocaleString('zh-TW')}</p>}
      {loadingCalendar ? <div className="loading-lines"><span /><span /></div> : <div className="daily-itinerary-calendar-list">
        {calendar.map((day) => <div className="daily-itinerary-calendar-day" key={day.date}>
          <div><strong>{dateLabel(day.date)}</strong><span>{day.officialNote || (day.officialIsWorkday ? '人事總處公告上班日' : '人事總處公告放假日')}{day.manualOverride ? ` · 人工調整：${day.overrideNote || '未註明'}` : ''}</span></div>
          <span className={`daily-itinerary-workday-state ${day.isWorkday ? 'is-workday' : ''}`}>{day.isWorkday ? '上班日' : '放假日'}</span>
          <button className="trip-action-button" type="button" onClick={() => toggleWorkday(day)} disabled={dispatchingMonth}>{day.manualOverride ? '恢復公告' : day.isWorkday ? '改為放假' : '改為上班'}</button>
        </div>)}
      </div>}
    </details>
  </section>;
}
