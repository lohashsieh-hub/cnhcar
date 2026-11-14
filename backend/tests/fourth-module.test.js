import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestAdminSession, logoutTestAdminSession, requestWithAdminSession as request } from './helpers.js';
import { app } from '../src/server.js';
import { initDb, closePool, query } from '../src/db.js';

test.before(async () => {
  process.env.NODE_ENV = 'test';
  await initDb();
  await query('DELETE FROM notifications');
  await query('DELETE FROM dispatches');
  await query('DELETE FROM travel_requests');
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

  const vehicleRes = await request(app).post('/api/vehicles').send({
    plateNo: 'LMN-7777',
    vehicleNo: 'V-303',
    vehicleType: 'car',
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

  const startRes = await request(app)
    .post(`/api/dispatches/${dispatchRes.body.id}/execute`)
    .send({
      tripStatus: 'in_progress',
      eventType: 'departed',
      message: '車輛已出發',
    });

  assert.equal(startRes.status, 201);
  assert.equal(startRes.body.tripStatus, 'in_progress');
  assert.equal(startRes.body.dispatchStatus, 'in_progress');

  const notificationRes = await request(app).get('/api/notifications');
  assert.equal(notificationRes.status, 200);
  assert.ok(notificationRes.body.some((item) => item.message.includes('車輛已出發')));

  const endRes = await request(app)
    .post(`/api/dispatches/${dispatchRes.body.id}/execute`)
    .send({
      tripStatus: 'completed',
      eventType: 'returned',
      message: '車輛已歸還',
    });

  assert.equal(endRes.status, 200);
  assert.equal(endRes.body.tripStatus, 'completed');
  assert.equal(endRes.body.dispatchStatus, 'completed');

  const completedNotifications = await request(app).get('/api/notifications');
  assert.ok(completedNotifications.body.some((item) => item.message.includes('車輛已歸還')));
});
