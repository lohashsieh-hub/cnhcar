import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCalendarResources,
  getCalendarDates,
  getCalendarRange,
  getResourceDayEvents,
  selectCalendarDispatches,
} from './dispatchCalendar.js';

function localDate(year, month, day, hour = 0) {
  return new Date(year, month - 1, day, hour);
}

function dispatch(id, overrides = {}) {
  return {
    id,
    requestId: id,
    vehicleId: 10,
    driverPersonId: 20,
    dispatchStatus: 'assigned',
    tripStatus: 'assigned',
    scheduledStartTime: '2026-11-26T10:00:00',
    scheduledEndTime: '2026-11-26T11:00:00',
    request_no: `TR-${id}`,
    plate_no: 'ABC-1234',
    driver_name: '王小明',
    ...overrides,
  };
}

test('week dates start Monday and cross month and year boundaries', () => {
  const dates = getCalendarDates(localDate(2026, 12, 31, 15), 'week');
  assert.equal(dates.length, 7);
  assert.deepEqual([dates[0].getFullYear(), dates[0].getMonth() + 1, dates[0].getDate()], [2026, 12, 28]);
  assert.deepEqual([dates[6].getFullYear(), dates[6].getMonth() + 1, dates[6].getDate()], [2027, 1, 3]);
});

test('day range uses local midnight boundaries even when selected date has a time', () => {
  const range = getCalendarRange(getCalendarDates(localDate(2026, 11, 26, 15), 'day'));
  assert.equal(range.start.getHours(), 0);
  assert.equal(range.start.getDate(), 26);
  assert.equal(range.end.getHours(), 0);
  assert.equal(range.end.getDate(), 27);
});

test('calendar selection includes overlapping scheduled states, excludes cancelled states and respects search', () => {
  const range = getCalendarRange([localDate(2026, 11, 26)]);
  const events = [
    dispatch(1, { scheduledStartTime: '2026-11-25T23:30:00', scheduledEndTime: '2026-11-26T00:30:00' }),
    dispatch(2, { tripStatus: 'completed', dispatchStatus: 'completed', scheduledStartTime: '2026-11-26T12:00:00' }),
    dispatch(3, { tripStatus: 'cancelled', dispatchStatus: 'cancelled' }),
    dispatch(4, { scheduledStartTime: '2026-11-27T00:00:00', scheduledEndTime: '2026-11-27T01:00:00' }),
  ];
  const requests = new Map([[2, { purpose: '會議', destination: '市府' }]]);
  assert.deepEqual(selectCalendarDispatches(events, requests, range).map((item) => item.id), [1, 2]);
  assert.deepEqual(selectCalendarDispatches(events, requests, range, '市府').map((item) => item.id), [2]);
});

test('resource lanes include active resources, resources with visible events, and omit unused disabled resources', () => {
  const events = [dispatch(1, { vehicleId: 11, driverPersonId: 21, plate_no: 'OLD-1', driver_name: '已停用駕駛' })];
  const vehicles = [
    { id: 10, plate_no: 'ACTIVE-1', status: 'available' },
    { id: 11, plate_no: 'OLD-1', status: 'disabled' },
    { id: 12, plate_no: 'OLD-2', status: 'disabled' },
  ];
  const persons = [
    { id: 20, name: '在職駕駛', is_eligible_driver: true, status: 'active' },
    { id: 21, name: '已停用駕駛', is_eligible_driver: true, status: 'disabled' },
    { id: 22, name: '未參與駕駛', is_eligible_driver: true, status: 'disabled' },
  ];
  assert.deepEqual(buildCalendarResources('vehicle', vehicles, persons, events).map((item) => item.id), ['10', '11']);
  assert.deepEqual(buildCalendarResources('driver', vehicles, persons, events).map((item) => item.id), ['20', '21']);
});

test('resource day events include overnight overlaps and sort by start time', () => {
  const date = localDate(2026, 11, 26);
  const events = [
    dispatch(2, { scheduledStartTime: '2026-11-26T12:00:00', scheduledEndTime: '2026-11-26T13:00:00' }),
    dispatch(1, { scheduledStartTime: '2026-11-25T23:30:00', scheduledEndTime: '2026-11-26T00:30:00' }),
    dispatch(3, { scheduledStartTime: '2026-11-27T00:00:00', scheduledEndTime: '2026-11-27T01:00:00' }),
  ];
  assert.deepEqual(getResourceDayEvents(events, 10, 'vehicle', date).map((item) => item.id), [1, 2]);
});
