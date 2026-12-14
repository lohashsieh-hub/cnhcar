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
  await query('DELETE FROM executions');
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
  await query('DELETE FROM executions');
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
  const vehicleCRes = await request(app).post('/api/vehicles').send({
    plateNo: 'RPT-1003',
    vehicleNo: 'V-9003',
    vehicleType: '電動車',
    seats: 5,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });
  assert.equal((await request(app).patch(`/api/vehicles/${vehicleBRes.body.id}`).send({ status: 'maintenance' })).status, 200);
  assert.equal((await request(app).patch(`/api/vehicles/${vehicleCRes.body.id}`).send({ status: 'disabled' })).status, 200);

  const requestRes = await request(app).post('/api/requests').send({
    createdByPersonId: driverRes.body.id,
    actualDriverPersonId: driverRes.body.id,
    unitId: unitRes.body.id,
    bookingType: 'dispatch',
    requestCategory: 'official_business',
    purpose: '報表測試',
    startTime: '2026-12-10T08:00:00',
    endTime: '2026-12-10T12:00:00',
    departureLocation: '總部',
    destination: '市區',
    passengerCount: 3,
    notes: '統計用車',
  });

  const dispatchResult = await query(
    `UPDATE dispatches SET vehicle_id=$1,driver_person_id=$2,dispatch_status='assigned',trip_status='assigned',
       scheduled_start_time=$3,scheduled_end_time=$4 WHERE request_id=$5 RETURNING id`,
    [vehicleARes.body.id, driverRes.body.id, '2026-12-10T08:30:00', '2026-12-10T11:30:00', requestRes.body.id],
  );
  assert.equal(dispatchResult.rows.length, 1);
  await query("UPDATE travel_requests SET status='approved' WHERE id=$1", [requestRes.body.id]);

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
  assert.equal(res.body.totalVehicles, 3);
  assert.equal(res.body.availableVehicles, 0);
  assert.equal(res.body.inUseVehicles, 1);
  assert.equal(res.body.maintenanceVehicles, 1);
  assert.equal(res.body.disabledVehicles, 1);
  assert.equal(res.body.requestSummary.total, 1);
  assert.ok(res.body.requestSummary.byStatus.approved >= 1);
  assert.equal(res.body.maintenanceSummary.total, 1);
  assert.equal(res.body.incidentSummary.total, 1);
  assert.equal(res.body.dispatchSummary.active, 1);
});
