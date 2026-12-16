import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { app } from '../src/server.js';
import { closePool, initDb, query } from '../src/db.js';

let agent;
let fixture = {};

test.before(async () => {
  await initDb();
  const suffix = randomUUID();
  const unit = await query(
    `INSERT INTO units (code,name,unit_type) VALUES ($1,$2,'department') RETURNING id`,
    [`DATE-CHANGE-${suffix}`, '改期測試單位'],
  );
  fixture.unitId = Number(unit.rows[0].id);
  const person = await query(
    `INSERT INTO persons (name,unit_id,email,status) VALUES ($1,$2,$3,'active') RETURNING id`,
    [`改期測試管理員-${suffix}`, fixture.unitId, `date-change-${suffix}@example.test`],
  );
  fixture.personId = Number(person.rows[0].id);
  const role = await query("SELECT id FROM roles WHERE code='admin'");
  fixture.username = `date-change-${suffix}`;
  fixture.password = 'date-change-test-password';
  const passwordHash = await bcrypt.hash(fixture.password, 4);
  const account = await query(
    `INSERT INTO accounts (username,email,password_hash,role_id,person_id,status)
     VALUES ($1,$2,$3,$4,$5,'active') RETURNING id`,
    [fixture.username, `date-change-${suffix}@example.test`, passwordHash, role.rows[0].id, fixture.personId],
  );
  fixture.accountId = Number(account.rows[0].id);

  agent = request.agent(app);
  const login = await agent.post('/api/auth/login').send({ username: fixture.username, password: fixture.password });
  assert.equal(login.status, 200, 'isolated test admin should be able to log in');

  const travelRequest = await query(
    `INSERT INTO travel_requests
       (request_no,created_by_person_id,requester_name,unit_id,booking_type,purpose,start_time,end_time,
        departure_location,destination,notes,status,resident_name)
     VALUES ($1,$2,'測試申請人',$3,'dispatch','門診','2026-12-16 08:15','2026-12-16 10:45',
        '住所','測試醫院','原申請備註','submitted','陳厚')
     RETURNING id`,
    [`DATE-CHANGE-${suffix}`, fixture.personId, fixture.unitId],
  );
  fixture.requestId = Number(travelRequest.rows[0].id);
  const dispatch = await query(
    `INSERT INTO dispatches (request_id,dispatch_status,trip_status,notes)
     VALUES ($1,'pending_assignment','pending_assignment','') RETURNING id`,
    [fixture.requestId],
  );
  fixture.dispatchId = Number(dispatch.rows[0].id);

  for (const leg of [
    { type: 'outbound', start: '2026-12-16 08:15', end: '2026-12-16 10:45' },
    { type: 'return', start: '2026-12-17 13:15', end: '2026-12-17 14:00' },
  ]) {
    const requestLeg = await query(
      `INSERT INTO travel_request_legs (request_id,leg_type,start_time,end_time,departure_location,destination)
       VALUES ($1,$2,$3,$4,'住所','測試醫院') RETURNING id`,
      [fixture.requestId, leg.type, leg.start, leg.end],
    );
    const dispatchLeg = await query(
      `INSERT INTO dispatch_legs (dispatch_id,leg_type,scheduled_start_time,scheduled_end_time,departure_location,destination)
       VALUES ($1,$2,$3,$4,'住所','測試醫院') RETURNING id`,
      [fixture.dispatchId, leg.type, leg.start, leg.end],
    );
    await query(
      'INSERT INTO dispatch_leg_requests (dispatch_leg_id,travel_request_leg_id) VALUES ($1,$2)',
      [dispatchLeg.rows[0].id, requestLeg.rows[0].id],
    );
  }
});

test.after(async () => {
  if (agent) await agent.post('/api/auth/logout');
  if (fixture.dispatchId) {
    await query("DELETE FROM audit_logs WHERE entity_type='dispatch' AND entity_id=$1", [fixture.dispatchId]);
  }
  if (fixture.requestId) await query('DELETE FROM travel_requests WHERE id=$1', [fixture.requestId]);
  if (fixture.accountId) await query('DELETE FROM accounts WHERE id=$1', [fixture.accountId]);
  if (fixture.personId) await query('DELETE FROM persons WHERE id=$1', [fixture.personId]);
  if (fixture.unitId) await query('DELETE FROM units WHERE id=$1', [fixture.unitId]);
  await closePool();
});

test('changes only the date for a pending request and shifts every leg without changing its status', async () => {
  const response = await agent
    .patch(`/api/requests/${fixture.requestId}/schedule-date`)
    .send({ date: '2026-12-19' });

  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.status, 'submitted');
  assert.equal(response.body.residentName, '陳厚');
  assert.equal(response.body.notes, '原申請備註');

  const requestResult = await query(
    `SELECT start_time::text,end_time::text,resident_name,notes,status
     FROM travel_requests WHERE id=$1`,
    [fixture.requestId],
  );
  assert.match(requestResult.rows[0].start_time, /^2026-12-19 08:15/);
  assert.match(requestResult.rows[0].end_time, /^2026-12-19 10:45/);
  assert.equal(requestResult.rows[0].resident_name, '陳厚');
  assert.equal(requestResult.rows[0].notes, '原申請備註');
  assert.equal(requestResult.rows[0].status, 'submitted');

  const legs = await query(
    `SELECT trl.leg_type,trl.start_time::text AS request_start,dl.scheduled_start_time::text AS dispatch_start
     FROM travel_request_legs trl
     JOIN dispatch_leg_requests dlr ON dlr.travel_request_leg_id=trl.id
     JOIN dispatch_legs dl ON dl.id=dlr.dispatch_leg_id
     WHERE trl.request_id=$1 ORDER BY trl.leg_type`,
    [fixture.requestId],
  );
  assert.equal(legs.rows.length, 2);
  assert.match(legs.rows.find((leg) => leg.leg_type === 'outbound').request_start, /^2026-12-19 08:15/);
  assert.match(legs.rows.find((leg) => leg.leg_type === 'return').request_start, /^2026-12-20 13:15/);
  assert.match(legs.rows.find((leg) => leg.leg_type === 'return').dispatch_start, /^2026-12-20 13:15/);

  const audit = await query(
    "SELECT action,details FROM audit_logs WHERE entity_type='dispatch' AND entity_id=$1 ORDER BY id DESC LIMIT 1",
    [fixture.dispatchId],
  );
  assert.equal(audit.rows[0].action, 'date_change');
  assert.deepEqual(JSON.parse(audit.rows[0].details), {
    requestId: fixture.requestId,
    fromDate: '2026-12-16',
    toDate: '2026-12-19',
    dayShift: 3,
  });
});

test('rejects invalid dates, request-content changes, and requests that are no longer unassigned', async () => {
  const invalidDate = await agent
    .patch(`/api/requests/${fixture.requestId}/schedule-date`)
    .send({ date: '2026-02-30' });
  assert.equal(invalidDate.status, 400);

  const changedContent = await agent
    .patch(`/api/requests/${fixture.requestId}/schedule-date`)
    .send({ date: '2026-12-20', residentName: '王大明' });
  assert.equal(changedContent.status, 400);

  await query("UPDATE dispatches SET dispatch_status='assigned' WHERE id=$1", [fixture.dispatchId]);
  const assignedRequest = await agent
    .patch(`/api/requests/${fixture.requestId}/schedule-date`)
    .send({ date: '2026-12-21' });
  assert.equal(assignedRequest.status, 409);

  const unchanged = await query(
    'SELECT start_time::text FROM travel_requests WHERE id=$1',
    [fixture.requestId],
  );
  assert.match(unchanged.rows[0].start_time, /^2026-12-19 08:15/);
});
