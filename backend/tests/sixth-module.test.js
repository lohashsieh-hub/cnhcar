import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestAdminSession, grantTestDriverRole, logoutTestAdminSession, requestWithAdminSession as request } from './helpers.js';
import { app } from '../src/server.js';
import { initDb, closePool, query } from '../src/db.js';

test.before(async () => {
  process.env.NODE_ENV = 'test';
  await initDb();
  await query('DELETE FROM maintenance_records');
  await query('DELETE FROM mileage_records');
  await query('DELETE FROM incident_reports');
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
  await query('DELETE FROM maintenance_records');
  await query('DELETE FROM mileage_records');
  await query('DELETE FROM incident_reports');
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

test('return fleet dashboard summary with request, maintenance and incident metrics', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'G-001',
    name: '總務統計室',
    unitType: 'department',
    status: 'active',
  });

  const driverRes = await request(app).post('/api/persons').send({
    name: '統計駕駛',
    unitId: unitRes.body.id,
    phone: '0910000111',
    email: 'report-driver@example.com',
    isDriver: true,
    selfDrivingEligible: false,
    status: 'active',
  });
  await grantTestDriverRole(driverRes.body.id);

  const vehicleARes = await request(app).post('/api/vehicles').send({
    plateNo: 'RPT-1001',
    vehicleNo: 'V-9001',
    vehicleType: '\u96fb\u52d5\u8eca',
    seats: 5,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });

  const vehicleBRes = await request(app).post('/api/vehicles').send({
    plateNo: 'RPT-1002',
    vehicleNo: 'V-9002',
    vehicleType: '\u5fa9\u5eb7\u5df4\u58eb',
    seats: 9,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });

  const requestRes = await request(app).post('/api/requests').send({
    createdByPersonId: driverRes.body.id,
    actualDriverPersonId: driverRes.body.id,
    unitId: unitRes.body.id,
    bookingType: 'dispatch',
    purpose: '報表測試',
    startTime: '2026-12-10T08:00:00',
    endTime: '2026-12-10T12:00:00',
    departureLocation: '總部',
    destination: '市區',
    passengerCount: 3,
    contactPhone: '0910000111',
    notes: '統計用車',
  });

  await request(app)
    .post(`/api/requests/${requestRes.body.id}/dispatch`)
    .send({
      vehicleId: vehicleARes.body.id,
      driverPersonId: driverRes.body.id,
      dispatchStatus: 'assigned',
      scheduledStartTime: '2026-12-10T08:30:00',
      scheduledEndTime: '2026-12-10T11:30:00',
      notes: '報表派車',
    });

  await request(app)
    .post(`/api/vehicles/${vehicleARes.body.id}/maintenance`)
    .send({
      maintenanceType: 'inspection',
      scheduledDate: '2026-12-04',
      completedDate: '2026-12-04',
      description: '年度檢查',
      cost: 3500,
      status: 'completed',
    });

  await request(app)
    .post(`/api/vehicles/${vehicleBRes.body.id}/incidents`)
    .send({
      incidentType: 'minor_collision',
      occurredAt: '2026-12-05T10:00:00',
      description: '停車擦撞',
      severity: 'low',
      status: 'reported',
    });

  const res = await request(app).get('/api/reports/dashboard');

  assert.equal(res.status, 200);
  assert.equal(res.body.totalVehicles, 2);
  assert.equal(res.body.requestSummary.total, 1);
  assert.ok(res.body.requestSummary.byStatus.approved >= 1);
  assert.equal(res.body.maintenanceSummary.total, 1);
  assert.equal(res.body.incidentSummary.total, 1);
  assert.equal(res.body.dispatchSummary.active, 1);
});
