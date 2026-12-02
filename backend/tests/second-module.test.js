import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestAdminSession, logoutTestAdminSession, requestWithAdminSession as request } from './helpers.js';
import { app } from '../src/server.js';
import { initDb, closePool, query } from '../src/db.js';

test.before(async () => {
  process.env.NODE_ENV = 'test';
  await initDb();
  await query('DELETE FROM dispatches');
  await query('DELETE FROM travel_requests');
  await query('DELETE FROM driver_leave_requests');
  await query('DELETE FROM driver_overtime_records');
  await query('DELETE FROM driver_leave_allowances');
  await query('DELETE FROM accounts');
  await query('DELETE FROM vehicles');
  await query('DELETE FROM persons');
  await query('DELETE FROM units');
  await createTestAdminSession(app);
});

test.after(async () => {
  await logoutTestAdminSession(app);
  await query('DELETE FROM dispatches');
  await query('DELETE FROM travel_requests');
  await query('DELETE FROM driver_leave_requests');
  await query('DELETE FROM driver_overtime_records');
  await query('DELETE FROM driver_leave_allowances');
  await query('DELETE FROM accounts');
  await query('DELETE FROM vehicles');
  await query('DELETE FROM persons');
  await query('DELETE FROM units');
  await closePool();
});

test('create self-drive request when driver is eligible', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'R-001',
    name: '研發一課',
    unitType: 'division',
    status: 'active',
  });

  const personRes = await request(app).post('/api/persons').send({
    name: '張自駕',
    unitId: unitRes.body.id,
    phone: '0911222333',
    email: 'driver1@example.com',
    isDriver: true,
    selfDrivingEligible: true,
    status: 'active',
  });

  const res = await request(app).post('/api/requests').send({
    createdByPersonId: personRes.body.id,
    actualDriverPersonId: personRes.body.id,
    unitId: unitRes.body.id,
    bookingType: 'self_drive',
    purpose: '會議出差',
    startTime: '2026-11-20T08:00:00',
    endTime: '2026-11-20T18:00:00',
    departureLocation: '總部',
    destination: '台北市政府',
    passengerCount: 2,
    contactPhone: '0911222333',
    notes: '會議用車',
  });

  assert.equal(res.status, 201);
  assert.match(res.body.requestNo, /^TR-/);
  assert.equal(res.body.bookingType, 'self_drive');
  assert.equal(res.body.status, 'submitted');
});

test('allow self-drive request without a personnel eligibility flag', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'R-002',
    name: '行政二課',
    unitType: 'division',
    status: 'active',
  });

  const personRes = await request(app).post('/api/persons').send({
    name: '李未核可',
    unitId: unitRes.body.id,
    phone: '0944555666',
    email: 'noteligible@example.com',
    isDriver: true,
    selfDrivingEligible: false,
    status: 'active',
  });

  const res = await request(app).post('/api/requests').send({
    createdByPersonId: personRes.body.id,
    actualDriverPersonId: personRes.body.id,
    unitId: unitRes.body.id,
    bookingType: 'self_drive',
    purpose: '例行出差',
    startTime: '2026-11-21T09:00:00',
    endTime: '2026-11-21T12:00:00',
    departureLocation: '機關',
    destination: '高雄',
    passengerCount: 1,
    contactPhone: '0944555666',
    notes: '未核可',
  });

  assert.equal(res.status, 201);
  assert.equal(res.body.bookingType, 'self_drive');
});

test('update paper status and correction status', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'R-003',
    name: '業務課',
    unitType: 'department',
    status: 'active',
  });

  const personRes = await request(app).post('/api/persons').send({
    name: '周申請',
    unitId: unitRes.body.id,
    phone: '0922333444',
    email: 'applicant3@example.com',
    isDriver: false,
    selfDrivingEligible: false,
    status: 'active',
  });

  const created = await request(app).post('/api/requests').send({
    createdByPersonId: personRes.body.id,
    actualDriverPersonId: personRes.body.id,
    unitId: unitRes.body.id,
    bookingType: 'dispatch',
    purpose: '培訓',
    startTime: '2026-11-22T10:00:00',
    endTime: '2026-11-22T13:00:00',
    departureLocation: '函館',
    destination: '會議中心',
    passengerCount: 4,
    contactPhone: '0922333444',
    notes: '培訓用車',
  });

  const paperUpdate = await request(app)
    .patch(`/api/requests/${created.body.id}/paper-status`)
    .send({ paperStatus: 'in_progress' });

  assert.equal(paperUpdate.status, 200);
  assert.equal(paperUpdate.body.paperStatus, 'in_progress');

  const statusUpdate = await request(app)
    .patch(`/api/requests/${created.body.id}/status`)
    .send({ status: 'pending_correction', correctionReason: '聯絡人電話須補' });

  assert.equal(statusUpdate.status, 200);
  assert.equal(statusUpdate.body.status, 'pending_correction');
  assert.match(statusUpdate.body.correctionReason, /電話/);
});
