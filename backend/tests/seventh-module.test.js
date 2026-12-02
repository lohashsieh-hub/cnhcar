import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestAdminSession, grantTestDriverRole, logoutTestAdminSession, requestWithAdminSession as request } from './helpers.js';
import { app } from '../src/server.js';
import { initDb, closePool, query } from '../src/db.js';

test.before(async () => {
  process.env.NODE_ENV = 'test';
  await initDb();
  await query('DELETE FROM audit_logs');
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
  await query('DELETE FROM audit_logs');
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

test('create and list audit log records for request and vehicle changes', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'A-001',
    name: '稽核室',
    unitType: 'department',
    status: 'active',
  });

  const driverRes = await request(app).post('/api/persons').send({
    name: '稽核駕駛',
    unitId: unitRes.body.id,
    phone: '0911111222',
    email: 'audit-driver@example.com',
    isDriver: true,
    selfDrivingEligible: false,
    status: 'active',
  });
  await grantTestDriverRole(driverRes.body.id);

  const vehicleRes = await request(app).post('/api/vehicles').send({
    plateNo: 'AUD-5555',
    vehicleNo: 'V-7001',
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
    purpose: '稽核測試',
    startTime: '2026-12-18T08:00:00',
    endTime: '2026-12-18T12:00:00',
    departureLocation: '總部',
    destination: '稽核地點',
    passengerCount: 2,
    contactPhone: '0911111222',
    notes: '稽核用車',
  });

  const auditCreateRes = await request(app)
    .post('/api/audit-logs')
    .send({
      entityType: 'travel_request',
      entityId: requestRes.body.id,
      action: 'create',
      actor: '稽核人員',
      details: '新增預約請求',
      notes: '建立稽核用例',
    });

  assert.equal(auditCreateRes.status, 201);
  assert.equal(auditCreateRes.body.entityType, 'travel_request');
  assert.equal(auditCreateRes.body.action, 'create');

  const vehicleAuditRes = await request(app)
    .post('/api/audit-logs')
    .send({
      entityType: 'vehicle',
      entityId: vehicleRes.body.id,
      action: 'update',
      actor: '車輛管理員',
      details: '車輛狀態調整為可用',
      notes: '定期檢查後更新狀態',
    });

  assert.equal(vehicleAuditRes.status, 201);

  const listRes = await request(app).get('/api/audit-logs');
  assert.equal(listRes.status, 200);
  assert.ok(listRes.body.some((item) => item.entityType === 'travel_request'));
  assert.ok(listRes.body.some((item) => item.entityType === 'vehicle'));
});
