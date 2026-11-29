export function addCalendarDays(value, amount) {
  const next = new Date(value);
  next.setDate(next.getDate() + amount);
  return next;
}

export function getWeekStart(value) {
  const start = new Date(value);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

export function getCalendarDates(value, view) {
  if (view !== 'week') return [new Date(value)];
  const monday = getWeekStart(value);
  return Array.from({ length: 7 }, (_, index) => addCalendarDays(monday, index));
}

export function getCalendarRange(dates) {
  const start = new Date(dates[0]);
  start.setHours(0, 0, 0, 0);
  const end = new Date(dates[dates.length - 1]);
  end.setHours(0, 0, 0, 0);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

export function calendarDateKey(value) {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function calendarDateLabel(value, options = {}) {
  return new Intl.DateTimeFormat('zh-TW', { month: 'numeric', day: 'numeric', ...options }).format(value);
}

export function calendarTimeLabel(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '時間未設定' : new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}

export function getDispatchResourceId(dispatch, mode) {
  return String(mode === 'vehicle' ? dispatch.vehicleId : dispatch.driverPersonId);
}

export function overlapsCalendarDay(dispatch, date) {
  const start = new Date(dispatch.scheduledStartTime);
  const end = new Date(dispatch.scheduledEndTime);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return false;
  const dayStart = new Date(date);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = addCalendarDays(dayStart, 1);
  return start < dayEnd && end > dayStart;
}

export function selectCalendarDispatches(dispatches, requestsById, range, search = '') {
  const searchText = search.toLowerCase();
  return dispatches.filter((dispatch) => {
    const status = dispatch.tripStatus || dispatch.dispatchStatus;
    const start = new Date(dispatch.scheduledStartTime);
    const end = new Date(dispatch.scheduledEndTime);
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
    .sort((first, second) => new Date(first.scheduledStartTime) - new Date(second.scheduledStartTime));
}
