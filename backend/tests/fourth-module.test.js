import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestAdminSession, grantTestDriverRole, logoutTestAdminSession, requestWithAdminSession as request } from './helpers.js';
import { app } from '../src/server.js';
import { initDb, closePool, query } from '../src/db.js';

test.before(async () => {
  process.env.NODE_ENV = 'test';
  await initDb();
  await query('DELETE FROM notifications');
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
  await query('DELETE FROM notifications');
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

test('update trip status and create notification when trip starts and ends', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'E-001',
    name: '車輛管理中心',
    unitType: 'department',
    status: 'active',
  });

  const driverRes = await request(app).post('/api/persons').send({
    name: '陳執行',
    unitId: unitRes.body.id,
    phone: '0911999888',
    email: 'driver5@example.com',
    isDriver: true,
    selfDrivingEligible: false,
    status: 'active',
  });
  await grantTestDriverRole(driverRes.body.id);

  const vehicleRes = await request(app).post('/api/vehicles').send({
    plateNo: 'LMN-7777',
    vehicleNo: 'V-303',
    vehicleType: '\u96fb\u52d5\u8eca',
    seats: 5,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });

  const requestRes = await request(app).post('/api/requests').send({
    createdByPersonId: driverRes.body.id,
    actualDriverPersonId: driverRes.body.id,
    unitId: unitRes.body.id,
    bookingType: 'dispatch',
    purpose: '市區巡檢',
    startTime: '2026-11-27T08:00:00',
    endTime: '2026-11-27T12:00:00',
    departureLocation: '總部',
    destination: '議會',
    passengerCount: 2,
    contactPhone: '0911999888',
    notes: '巡檢任務',
  });

  const dispatchRes = await request(app)
    .post(`/api/requests/${requestRes.body.id}/dispatch`)
    .send({
      vehicleId: vehicleRes.body.id,
      driverPersonId: driverRes.body.id,
      dispatchStatus: 'assigned',
      scheduledStartTime: '2026-11-27T08:30:00',
      scheduledEndTime: '2026-11-27T11:30:00',
      notes: '巡檢排班',
    });

  await query(
    `INSERT INTO mileage_records (vehicle_id, record_date, mileage, remark)
     VALUES ($1, '2026-11-26', 10480, '前次里程')`,
    [vehicleRes.body.id],
  );
  await query(
    `INSERT INTO dispatches (
       request_id, vehicle_id, driver_person_id, dispatch_status, trip_status,
       scheduled_start_time, scheduled_end_time, started_at, completed_at,
       start_mileage, end_mileage
     ) VALUES ($1, $2, $3, 'completed', 'completed',
       '2026-11-26T06:00:00', '2026-11-26T07:00:00', '2026-11-26T06:00:00', '2026-11-26T07:00:00',
       10300, 10500)`,
    [requestRes.body.id, vehicleRes.body.id, driverRes.body.id],
  );

  const missingStartMileage = await request(app)
    .post(`/api/dispatches/${dispatchRes.body.id}/execute`)
    .send({ tripStatus: 'in_progress' });
  assert.equal(missingStartMileage.status, 400);

  const staleStartMileage = await request(app)
    .post(`/api/dispatches/${dispatchRes.body.id}/execute`)
    .send({ tripStatus: 'in_progress', startMileage: 10499 });
  assert.equal(staleStartMileage.status, 409);

  const startRes = await request(app)
    .post(`/api/dispatches/${dispatchRes.body.id}/execute`)
    .send({
      tripStatus: 'in_progress',
      startMileage: 10520,
      eventType: 'departed',
      message: '車輛已出發',
    });

  assert.equal(startRes.status, 201);
  assert.equal(startRes.body.tripStatus, 'in_progress');
  assert.equal(startRes.body.dispatchStatus, 'in_progress');
  assert.equal(startRes.body.startMileage, 10520);

  const notificationRes = await request(app).get('/api/notifications');
  assert.equal(notificationRes.status, 200);
  assert.ok(notificationRes.body.some((item) => item.message.includes('車輛已出發')));

  const endRes = await request(app)
    .post(`/api/dispatches/${dispatchRes.body.id}/execute`)
    .send({
      tripStatus: 'completed',
      endMileage: 10519,
      eventType: 'returned',
      message: '車輛已歸還',
    });

  assert.equal(endRes.status, 400);

  const completedRes = await request(app)
    .post(`/api/dispatches/${dispatchRes.body.id}/execute`)
    .send({
      tripStatus: 'completed',
      endMileage: 10545,
      eventType: 'returned',
      message: '車輛已歸還',
    });

  assert.equal(completedRes.status, 200);
  assert.equal(completedRes.body.tripStatus, 'completed');
  assert.equal(completedRes.body.dispatchStatus, 'completed');
  assert.equal(completedRes.body.endMileage, 10545);
  assert.equal(completedRes.body.distance, 25);

  const completedNotifications = await request(app).get('/api/notifications');
  assert.ok(completedNotifications.body.some((item) => item.message.includes('車輛已歸還')));
});
