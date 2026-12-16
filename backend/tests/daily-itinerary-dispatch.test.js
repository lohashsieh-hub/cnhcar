import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { app } from '../src/server.js';
import { closePool, initDb, query } from '../src/db.js';

let agent;
let dispatcherAgent;
const fixture = {
  vehicleIds: [],
  personIds: [],
  originalCalendarRows: [],
  originalCurrentCalendarRows: [],
  originalTemplateRows: [],
  originalRequestIds: [],
  originalCurrentMonthRequestIds: [],
  originalCounterRows: [],
};

function makeCalendarCsv(year, workdayDate) {
  const rows = ['西元日期,星期,是否放假,備註'];
  const workdayDates = new Set(Array.isArray(workdayDate) ? workdayDate : [workdayDate]);
  const daysInYear = new Date(Date.UTC(year, 1, 29)).getUTCDate() === 29 ? 366 : 365;
  for (let day = 1; day <= daysInYear; day += 1) {
    const date = new Date(Date.UTC(year, 0, day)).toISOString().slice(0, 10).replace(/-/g, '');
    rows.push(`${date},一,${workdayDates.has(date) ? '0' : '2'},`);
  }
  return rows.join('\r\n');
}

test.before(async () => {
  await initDb();
  const suffix = randomUUID();
  const currentDates = await query(
    `SELECT to_char(date_trunc('year',NOW() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM-DD') AS annual_date,
       EXTRACT(YEAR FROM (NOW() AT TIME ZONE 'Asia/Taipei'))::int AS current_year,
       EXTRACT(MONTH FROM (NOW() AT TIME ZONE 'Asia/Taipei'))::int AS current_month,
       to_char((NOW() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM-DD') AS today`,
  );
  fixture.counterDate = currentDates.rows[0].annual_date;
  fixture.currentYear = Number(currentDates.rows[0].current_year);
  fixture.currentMonth = Number(currentDates.rows[0].current_month);
  fixture.currentMonthStart = `${fixture.currentYear}-${String(fixture.currentMonth).padStart(2, '0')}-01`;
  fixture.currentMonthEnd = `${fixture.currentYear}-${String(fixture.currentMonth).padStart(2, '0')}-${String(new Date(fixture.currentYear, fixture.currentMonth, 0).getDate()).padStart(2, '0')}`;
  const counterRows = await query(
    `SELECT document_type,document_date,last_number
     FROM daily_document_counters WHERE document_type='F' AND document_date=$1::date`,
    [fixture.counterDate],
  );
  fixture.originalCounterRows = counterRows.rows;

  for (let year = 2099; year >= 2080; year -= 1) {
    const dateRange = [`${year}-12-01`, `${year + 1}-01-01`];
    const existing = await query(
      `SELECT id FROM travel_requests
       WHERE daily_itinerary_type IS NOT NULL
         AND daily_itinerary_date >= $1::date AND daily_itinerary_date < $2::date`,
      dateRange,
    );
    if (!existing.rows.length) {
      fixture.year = year;
      break;
    }
  }
  assert.ok(fixture.year, 'a clean future test month should be available');
  fixture.monthStart = `${fixture.year}-12-01`;
  fixture.monthEnd = `${fixture.year + 1}-01-01`;
  fixture.originalRequestIds = (await query(
    `SELECT id FROM travel_requests
     WHERE daily_itinerary_type IS NOT NULL
       AND daily_itinerary_date >= $1::date AND daily_itinerary_date < $2::date`,
    [fixture.monthStart, fixture.monthEnd],
  )).rows.map((row) => Number(row.id));
  fixture.originalCalendarRows = (await query(
    `SELECT to_char(work_date,'YYYY-MM-DD') AS work_date,is_workday,official_is_workday,
       official_note,manual_override,override_note,official_updated_at,updated_at
     FROM official_workday_calendar
     WHERE work_date >= $1::date AND work_date < $2::date`,
    [`${fixture.year}-01-01`, `${fixture.year + 1}-01-01`],
  )).rows;
  fixture.originalCurrentCalendarRows = (await query(
    `SELECT to_char(work_date,'YYYY-MM-DD') AS work_date,is_workday,official_is_workday,
       official_note,manual_override,override_note,official_updated_at,updated_at
     FROM official_workday_calendar
     WHERE work_date >= $1::date AND work_date < $2::date`,
    [`${fixture.currentYear}-01-01`, `${fixture.currentYear + 1}-01-01`],
  )).rows;
  fixture.originalCurrentMonthRequestIds = (await query(
    `SELECT id FROM travel_requests
     WHERE daily_itinerary_type IS NOT NULL
       AND daily_itinerary_date >= $1::date AND daily_itinerary_date <= $2::date`,
    [fixture.currentMonthStart, fixture.currentMonthEnd],
  )).rows.map((row) => Number(row.id));
  const overriddenHolidays = new Set(fixture.originalCurrentCalendarRows
    .filter((row) => row.manual_override && !row.is_workday)
    .map((row) => row.work_date));
  const firstDay = Number(String(currentDates.rows[0].today).slice(8, 10));
  const lastDay = Number(fixture.currentMonthEnd.slice(8, 10));
  for (let day = firstDay - 1; day >= 1; day -= 1) {
    const date = `${fixture.currentYear}-${String(fixture.currentMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (!overriddenHolidays.has(date)) {
      fixture.currentPastWorkdayDate = date;
      break;
    }
  }
  for (let day = lastDay; day >= firstDay; day -= 1) {
    const date = `${fixture.currentYear}-${String(fixture.currentMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (date <= fixture.currentMonthEnd && !overriddenHolidays.has(date)) {
      fixture.currentFutureWorkdayDate = date.replace(/-/g, '');
      break;
    }
  }
  fixture.currentPastWorkdayDate = fixture.currentPastWorkdayDate?.replace(/-/g, '');
  fixture.originalTemplateRows = (await query(
    `SELECT trip_type,slot_no,scheduled_start_time,scheduled_end_time,vehicle_id,driver_person_id,updated_at
     FROM daily_itinerary_templates`,
  )).rows;

  const socialUnit = await query(
    "SELECT id FROM units WHERE name='社工科' AND status='active' ORDER BY id LIMIT 1",
  );
  if (socialUnit.rows[0]) {
    fixture.unitId = Number(socialUnit.rows[0].id);
  } else {
    const createdUnit = await query(
      `INSERT INTO units (code,name,unit_type,status)
       VALUES ($1,'社工科','department','active') RETURNING id`,
      [`ITINERARY-${suffix}`],
    );
    fixture.unitId = Number(createdUnit.rows[0].id);
    fixture.createdUnit = true;
  }

  const role = await query("SELECT id FROM roles WHERE code='admin'");
  const dispatcherRole = await query("SELECT id FROM roles WHERE code='dispatcher'");
  const adminPassword = 'daily-itinerary-test-password';
  const adminPerson = await query(
    `INSERT INTO persons (name,unit_id,email,status)
     VALUES ($1,$2,$3,'active') RETURNING id`,
    [`固定行程測試管理員-${suffix}`, fixture.unitId, `daily-itinerary-${suffix}@example.test`],
  );
  fixture.adminPersonId = Number(adminPerson.rows[0].id);
  const account = await query(
    `INSERT INTO accounts (username,email,password_hash,role_id,person_id,status)
     VALUES ($1,$2,$3,$4,$5,'active') RETURNING id`,
    [
      `daily-itinerary-${suffix}`,
      `daily-itinerary-login-${suffix}@example.test`,
      await bcrypt.hash(adminPassword, 4),
      role.rows[0].id,
      fixture.adminPersonId,
    ],
  );
  fixture.accountId = Number(account.rows[0].id);
  agent = request.agent(app);
  const login = await agent.post('/api/auth/login').send({
    username: `daily-itinerary-${suffix}`,
    password: adminPassword,
  });
  assert.equal(login.status, 200, 'test admin should be able to log in');
  const dispatcherAccount = await query(
    `INSERT INTO accounts (username,email,password_hash,role_id,person_id,status)
     VALUES ($1,$2,$3,$4,$5,'active') RETURNING id`,
    [
      `daily-itinerary-dispatcher-${suffix}`,
      `daily-itinerary-dispatcher-${suffix}@example.test`,
      await bcrypt.hash(adminPassword, 4),
      dispatcherRole.rows[0].id,
      fixture.adminPersonId,
    ],
  );
  fixture.dispatcherAccountId = Number(dispatcherAccount.rows[0].id);
  dispatcherAgent = request.agent(app);
  const dispatcherLogin = await dispatcherAgent.post('/api/auth/login').send({
    username: `daily-itinerary-dispatcher-${suffix}`,
    password: adminPassword,
  });
  assert.equal(dispatcherLogin.status, 200, 'test dispatcher should be able to log in');

  for (let slot = 1; slot <= 4; slot += 1) {
    const person = await query(
      `INSERT INTO persons (name,unit_id,is_driver,status)
       VALUES ($1,$2,TRUE,'active') RETURNING id`,
      [`固定行程測試駕駛-${suffix}-${slot}`, fixture.unitId],
    );
    fixture.personIds.push(Number(person.rows[0].id));
    const vehicle = await query(
      `INSERT INTO vehicles (plate_no,vehicle_type,seats,owner_unit_id,status)
       VALUES ($1,'1+12人座中巴',13,$2,'available') RETURNING id`,
      [`IT${suffix.replace(/-/g, '').slice(0, 6)}${slot}`, fixture.unitId],
    );
    fixture.vehicleIds.push(Number(vehicle.rows[0].id));
  }

  const templateAssignments = [
    { type: 'pickup', slot: 1, person: 0, vehicle: 0, start: '08:00', end: '09:00' },
    { type: 'pickup', slot: 2, person: 1, vehicle: 1, start: '09:00', end: '10:00' },
    { type: 'dropoff', slot: 1, person: 2, vehicle: 2, start: '15:00', end: '16:00' },
    { type: 'dropoff', slot: 2, person: 3, vehicle: 3, start: '16:00', end: '17:00' },
  ];
  for (const assignment of templateAssignments) {
    await query(
      `UPDATE daily_itinerary_templates
       SET scheduled_start_time=$1::time,scheduled_end_time=$2::time,vehicle_id=$3,driver_person_id=$4
       WHERE trip_type=$5 AND slot_no=$6`,
      [
        assignment.start,
        assignment.end,
        fixture.vehicleIds[assignment.vehicle],
        fixture.personIds[assignment.person],
        assignment.type,
        assignment.slot,
      ],
    );
  }

  const originalWorkdayFetch = globalThis.fetch;
  fixture.originalWorkdayFetch = originalWorkdayFetch;
  const csvByYear = new Map([
    [fixture.year, makeCalendarCsv(fixture.year, `${fixture.year}1228`)],
    [fixture.currentYear, makeCalendarCsv(fixture.currentYear, [
      fixture.currentPastWorkdayDate || '00000000',
      fixture.currentFutureWorkdayDate || '00000000',
    ])],
  ]);
  const resources = [...csvByYear.keys()].map((year) => ({
    resourceDescription: `${year - 1911}年政府行政機關辦公日曆表`,
    resourceFormat: 'CSV',
    resourceDownloadUrl: `https://www.dgpa.gov.tw/${year}.csv`,
  }));
  globalThis.fetch = async (url) => {
    if (String(url).includes('data.gov.tw')) {
      return {
        ok: true,
        json: async () => ({
          result: {
            distribution: resources,
          },
        }),
      };
    }
    const year = Number(String(url).match(/(\d{4})\.csv$/)?.[1]);
    return { ok: true, text: async () => csvByYear.get(year) };
  };
});

test.after(async () => {
  try {
    if (agent) await agent.post('/api/auth/logout');
    if (dispatcherAgent) await dispatcherAgent.post('/api/auth/logout');
    globalThis.fetch = fixture.originalWorkdayFetch || globalThis.fetch;
    if (fixture.year) {
      await query(
        `DELETE FROM travel_requests
         WHERE daily_itinerary_type IS NOT NULL
           AND daily_itinerary_date >= $1::date AND daily_itinerary_date < $2::date
           AND NOT (id=ANY($3::int[]))`,
        [fixture.monthStart, fixture.monthEnd, fixture.originalRequestIds],
      );
      await query(
        `DELETE FROM official_workday_calendar
         WHERE work_date >= $1::date AND work_date < $2::date
           AND NOT (work_date=ANY($3::date[]))`,
        [`${fixture.year}-01-01`, `${fixture.year + 1}-01-01`, fixture.originalCalendarRows.map((row) => row.work_date)],
      );
      for (const row of fixture.originalCalendarRows) {
        await query(
          `INSERT INTO official_workday_calendar
             (work_date,is_workday,official_is_workday,official_note,manual_override,override_note,official_updated_at,updated_at)
           VALUES ($1::date,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (work_date) DO UPDATE SET
             is_workday=EXCLUDED.is_workday,official_is_workday=EXCLUDED.official_is_workday,
             official_note=EXCLUDED.official_note,manual_override=EXCLUDED.manual_override,
             override_note=EXCLUDED.override_note,official_updated_at=EXCLUDED.official_updated_at,
             updated_at=EXCLUDED.updated_at`,
          [
            row.work_date,
            row.is_workday,
            row.official_is_workday,
            row.official_note,
            row.manual_override,
            row.override_note,
            row.official_updated_at,
            row.updated_at,
          ],
        );
      }
    }
    if (fixture.currentYear) {
      await query(
        `DELETE FROM travel_requests
         WHERE daily_itinerary_type IS NOT NULL
           AND daily_itinerary_date >= $1::date AND daily_itinerary_date <= $2::date
           AND NOT (id=ANY($3::int[]))`,
        [fixture.currentMonthStart, fixture.currentMonthEnd, fixture.originalCurrentMonthRequestIds],
      );
      await query(
        `DELETE FROM official_workday_calendar
         WHERE work_date >= $1::date AND work_date < $2::date
           AND NOT (work_date=ANY($3::date[]))`,
        [`${fixture.currentYear}-01-01`, `${fixture.currentYear + 1}-01-01`, fixture.originalCurrentCalendarRows.map((row) => row.work_date)],
      );
      for (const row of fixture.originalCurrentCalendarRows) {
        await query(
          `INSERT INTO official_workday_calendar
             (work_date,is_workday,official_is_workday,official_note,manual_override,override_note,official_updated_at,updated_at)
           VALUES ($1::date,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (work_date) DO UPDATE SET
             is_workday=EXCLUDED.is_workday,official_is_workday=EXCLUDED.official_is_workday,
             official_note=EXCLUDED.official_note,manual_override=EXCLUDED.manual_override,
             override_note=EXCLUDED.override_note,official_updated_at=EXCLUDED.official_updated_at,
             updated_at=EXCLUDED.updated_at`,
          [
            row.work_date,
            row.is_workday,
            row.official_is_workday,
            row.official_note,
            row.manual_override,
            row.override_note,
            row.official_updated_at,
            row.updated_at,
          ],
        );
      }
    }

    for (const row of fixture.originalTemplateRows) {
      await query(
        `UPDATE daily_itinerary_templates
         SET scheduled_start_time=$1,scheduled_end_time=$2,vehicle_id=$3,driver_person_id=$4,updated_at=$5
         WHERE trip_type=$6 AND slot_no=$7`,
        [
          row.scheduled_start_time,
          row.scheduled_end_time,
          row.vehicle_id,
          row.driver_person_id,
          row.updated_at,
          row.trip_type,
          row.slot_no,
        ],
      );
    }
    if (fixture.counterDate) {
      await query(
        "DELETE FROM daily_document_counters WHERE document_type='F' AND document_date=$1::date",
        [fixture.counterDate],
      );
      for (const row of fixture.originalCounterRows) {
        await query(
          `INSERT INTO daily_document_counters (document_type,document_date,last_number)
           VALUES ($1,$2,$3) ON CONFLICT (document_type,document_date)
           DO UPDATE SET last_number=EXCLUDED.last_number`,
          [row.document_type, row.document_date, row.last_number],
        );
      }
    }
    if (fixture.vehicleIds.length) {
      await query('DELETE FROM vehicles WHERE id=ANY($1::int[])', [fixture.vehicleIds]);
    }
    if (fixture.accountId) await query('DELETE FROM accounts WHERE id=$1', [fixture.accountId]);
    if (fixture.dispatcherAccountId) await query('DELETE FROM accounts WHERE id=$1', [fixture.dispatcherAccountId]);
    const personIds = [...fixture.personIds, fixture.adminPersonId].filter(Boolean);
    if (personIds.length) await query('DELETE FROM persons WHERE id=ANY($1::int[])', [personIds]);
    if (fixture.createdUnit && fixture.unitId) await query('DELETE FROM units WHERE id=$1', [fixture.unitId]);
  } finally {
    await closePool();
  }
});

test('calendar reads do not dispatch; the explicit monthly action dispatches once', async () => {
  const date = `${fixture.year}-12-24`;
  const holidayRequest = await query(
    `INSERT INTO travel_requests
       (request_no,unit_id,actual_driver_person_id,booking_type,purpose,start_time,end_time,
        departure_location,destination,paper_status,status,request_category,daily_itinerary_date,
        daily_itinerary_type,daily_itinerary_no)
     VALUES ($1,$2,$3,'dispatch','日照',$4,$5,'市區','市區','not_submitted','approved','daycare',$6::date,'pickup',1)
     RETURNING id`,
    [
      `ITINERARY-READ-${randomUUID()}`,
      fixture.unitId,
      fixture.personIds[0],
      `${date} 08:00:00`,
      `${date} 09:00:00`,
      date,
    ],
  );
  const calendar = await agent.get(`/api/daily-itineraries?year=${fixture.year}&month=12&refreshCalendar=true`);
  assert.equal(calendar.status, 200, JSON.stringify(calendar.body));
  assert.equal(calendar.body.templatesConfigured, true);
  const afterRead = await query(
    `SELECT id FROM travel_requests
     WHERE daily_itinerary_type IS NOT NULL
       AND daily_itinerary_date >= $1::date AND daily_itinerary_date < $2::date`,
    [fixture.monthStart, fixture.monthEnd],
  );
  assert.deepEqual(afterRead.rows.map((row) => Number(row.id)), [Number(holidayRequest.rows[0].id)]);

  const dispatch = await agent.post('/api/daily-itineraries/dispatch').send({ year: fixture.year, month: 12 });
  assert.equal(dispatch.status, 200, JSON.stringify(dispatch.body));
  assert.equal(dispatch.body.createdDispatchCount, 4);
  assert.equal(dispatch.body.removedDispatchCount, 1);
  const repeatedDispatch = await agent.post('/api/daily-itineraries/dispatch').send({ year: fixture.year, month: 12 });
  assert.equal(repeatedDispatch.status, 200, JSON.stringify(repeatedDispatch.body));
  assert.equal(repeatedDispatch.body.createdDispatchCount, 0);
});

test('dispatchers can dispatch the server current month without calendar-management access', async (context) => {
  if (!fixture.currentPastWorkdayDate || !fixture.currentFutureWorkdayDate) {
    return context.skip('no dispatchable days before and after today are available');
  }
  if (fixture.originalCurrentMonthRequestIds.length) {
    return context.skip('current month already contains daily itinerary requests');
  }

  const selectedMonthDispatch = await dispatcherAgent.post('/api/daily-itineraries/dispatch')
    .send({ year: fixture.year, month: 12 });
  assert.equal(selectedMonthDispatch.status, 403);

  const dispatch = await dispatcherAgent.post('/api/daily-itineraries/dispatch-current-month');
  assert.equal(dispatch.status, 200, JSON.stringify(dispatch.body));
  assert.equal(dispatch.body.year, fixture.currentYear);
  assert.equal(dispatch.body.month, fixture.currentMonth);
  assert.ok(dispatch.body.createdDispatchCount >= 8);
  const pastWorkdayDispatches = await query(
    `SELECT COUNT(*)::int AS total FROM travel_requests
     WHERE daily_itinerary_type IS NOT NULL AND daily_itinerary_date=$1::date`,
    [`${fixture.currentPastWorkdayDate.slice(0, 4)}-${fixture.currentPastWorkdayDate.slice(4, 6)}-${fixture.currentPastWorkdayDate.slice(6, 8)}`],
  );
  assert.equal(pastWorkdayDispatches.rows[0].total, 4);

  const repeatedDispatch = await dispatcherAgent.post('/api/daily-itineraries/dispatch-current-month');
  assert.equal(repeatedDispatch.status, 200, JSON.stringify(repeatedDispatch.body));
  assert.equal(repeatedDispatch.body.createdDispatchCount, 0);
});
