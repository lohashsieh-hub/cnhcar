const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const taipeiDateTimeFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function getTaipeiParts(value) {
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/);
    if (match) return {
      year: Number(match[1]), month: Number(match[2]), day: Number(match[3]),
      hour: Number(match[4] || 0), minute: Number(match[5] || 0), second: Number(match[6] || 0),
      millisecond: Number((match[7] || '0').padEnd(3, '0')),
    };
  }
  const date = value instanceof Date ? value : parseTaipeiInstant(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = Object.fromEntries(taipeiDateTimeFormatter.formatToParts(date).map(({ type, value: part }) => [type, part]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second), millisecond: 0 };
}

function makeTaipeiDate(year, month, day, hour = 0, minute = 0, second = 0, millisecond = 0) {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond) - TAIPEI_OFFSET_MS);
}

export function parseTaipeiInstant(value) {
  if (value instanceof Date) return value;
  const text = String(value || '').trim();
  if (!text) return new Date(Number.NaN);
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) return new Date(text);
  const parts = getTaipeiParts(text);
  return parts ? makeTaipeiDate(parts.year, parts.month, parts.day, parts.hour, parts.minute, parts.second, parts.millisecond) : new Date(text);
}

export function addCalendarDays(value, amount) {
  const parts = getTaipeiParts(value);
  if (!parts) return new Date(Number.NaN);
  const shiftedDay = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + amount));
  return makeTaipeiDate(shiftedDay.getUTCFullYear(), shiftedDay.getUTCMonth() + 1, shiftedDay.getUTCDate(), parts.hour, parts.minute, parts.second, parts.millisecond);
}

export function getWeekStart(value) {
  const parts = getTaipeiParts(value);
  if (!parts) return new Date(Number.NaN);
  const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
  const monday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - ((weekday + 6) % 7)));
  return makeTaipeiDate(monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate());
}

export function getCalendarDates(value, view) {
  if (view !== 'week') {
    const parts = getTaipeiParts(value);
    return parts ? [makeTaipeiDate(parts.year, parts.month, parts.day)] : [new Date(Number.NaN)];
  }
  const monday = getWeekStart(value);
  return Array.from({ length: 7 }, (_, index) => addCalendarDays(monday, index));
}

export function getCalendarRange(dates) {
  const startParts = getTaipeiParts(dates[0]);
  const endParts = getTaipeiParts(dates[dates.length - 1]);
  const start = startParts ? makeTaipeiDate(startParts.year, startParts.month, startParts.day) : new Date(Number.NaN);
  const end = endParts ? addCalendarDays(makeTaipeiDate(endParts.year, endParts.month, endParts.day), 1) : new Date(Number.NaN);
  return { start, end };
}

export function calendarDateKey(value) {
  const parts = getTaipeiParts(value);
  return parts ? `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}` : '';
}

export function calendarDateLabel(value, options = {}) {
  const date = parseTaipeiInstant(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('zh-TW-u-ca-roc', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Taipei', ...(options.weekday ? { weekday: options.weekday } : {}) }).formatToParts(date);
  const valueOf = (type) => parts.find((part) => part.type === type)?.value.replace(/\D/g, '') || '';
  const dateLabel = `${valueOf('year')}/${valueOf('month').padStart(2, '0')}/${valueOf('day').padStart(2, '0')}`;
  const weekday = parts.find((part) => part.type === 'weekday')?.value;
  return weekday ? `${dateLabel} ${weekday}` : dateLabel;
}

export function calendarTimeLabel(value) {
  const date = parseTaipeiInstant(value);
  return Number.isNaN(date.getTime()) ? '\u6642\u9593\u672a\u8a2d\u5b9a' : new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Taipei' }).format(date);
}

export function getDispatchResourceId(dispatch, mode) {
  return String(mode === 'vehicle' ? dispatch.vehicleId : dispatch.driverPersonId);
}

export function overlapsCalendarDay(dispatch, date) {
  const start = parseTaipeiInstant(dispatch.scheduledStartTime);
  const end = parseTaipeiInstant(dispatch.scheduledEndTime);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return false;
  const parts = getTaipeiParts(date);
  if (!parts) return false;
  const dayStart = makeTaipeiDate(parts.year, parts.month, parts.day);
  const dayEnd = addCalendarDays(dayStart, 1);
  return start < dayEnd && end > dayStart;
}

export function selectCalendarDispatches(dispatches, requestsById, range, search = '') {
  const searchText = search.toLowerCase();
  return dispatches.filter((dispatch) => {
    const status = dispatch.tripStatus || dispatch.dispatchStatus;
    const start = parseTaipeiInstant(dispatch.scheduledStartTime);
    const end = parseTaipeiInstant(dispatch.scheduledEndTime);
    const request = requestsById.get(Number(dispatch.requestId));
    const text = `${dispatch.request_no || ''} ${dispatch.plate_no || ''} ${dispatch.driver_name || ''} ${request?.unit_name || ''} ${request?.purpose || ''} ${request?.departureLocation || ''} ${request?.destination || ''}`.toLowerCase();
    return ['assigned', 'in_progress', 'completed'].includes(status)
      && !Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime())
      && start < range.end && end > range.start
      && text.includes(searchText);
  });
}
export function buildCalendarResources(mode, vehicles, persons, dispatches) {
  const known = mode === 'vehicle'
    ? vehicles.map((vehicle) => ({
      id: String(vehicle.id),
      name: vehicle.plate_no || vehicle.vehicle_no || `車輛 #${vehicle.id}`,
      detail: vehicle.owner_unit_name || vehicle.vehicle_type || '',
      status: vehicle.status,
    }))
    : persons.filter((person) => person.is_eligible_driver).map((person) => ({
      id: String(person.id),
      name: person.name || `駕駛 #${person.id}`,
      detail: person.unit_name || '',
      status: person.status,
    }));
  const ids = new Set(known.map((resource) => resource.id));
  const eventIds = new Set(dispatches.map((dispatch) => getDispatchResourceId(dispatch, mode)));
  const resources = known.filter((resource) => resource.status !== 'disabled' || eventIds.has(resource.id));
  for (const dispatch of dispatches) {
    const id = getDispatchResourceId(dispatch, mode);
    if (!id || ids.has(id)) continue;
    ids.add(id);
    resources.push({
      id,
      name: mode === 'vehicle' ? (dispatch.plate_no || `車輛 #${id}`) : (dispatch.driver_name || `駕駛 #${id}`),
      detail: '已停用資源',
      status: 'disabled',
    });
  }
  return resources;
}

export function getResourceDayEvents(dispatches, resourceId, mode, date) {
  return dispatches
    .filter((dispatch) => getDispatchResourceId(dispatch, mode) === String(resourceId))
    .filter((dispatch) => overlapsCalendarDay(dispatch, date))
    .sort((first, second) => parseTaipeiInstant(first.scheduledStartTime) - parseTaipeiInstant(second.scheduledStartTime));
}
