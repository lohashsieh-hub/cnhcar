import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestAdminSession, logoutTestAdminSession, requestWithAdminSession as request } from './helpers.js';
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

test('create maintenance, mileage and incident records for a vehicle', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'F-001',
    name: '車輛維護科',
    unitType: 'department',
    status: 'active',
  });

  const vehicleRes = await request(app).post('/api/vehicles').send({
    plateNo: 'OPQ-9090',
    vehicleNo: 'V-505',
    vehicleType: '\u96fb\u52d5\u8eca',
    seats: 5,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });

  const maintenanceRes = await request(app)
    .post(`/api/vehicles/${vehicleRes.body.id}/maintenance`)
    .send({
      maintenanceType: 'oil_change',
      scheduledDate: '2026-12-01',
      completedDate: '2026-12-01',
      description: '更換機油與濾芯',
      cost: 2400,
      status: 'completed',
    });

  assert.equal(maintenanceRes.status, 201);
  assert.equal(maintenanceRes.body.maintenanceType, 'oil_change');
  assert.equal(maintenanceRes.body.status, 'completed');

  const mileageRes = await request(app)
    .post(`/api/vehicles/${vehicleRes.body.id}/mileage`)
    .send({
      recordDate: '2026-12-02',
      mileage: 12580,
      remark: '定期校正里程',
    });

  assert.equal(mileageRes.status, 201);
  assert.equal(mileageRes.body.mileage, 12580);

  const incidentRes = await request(app)
    .post(`/api/vehicles/${vehicleRes.body.id}/incidents`)
    .send({
      incidentType: 'minor_collision',
      occurredAt: '2026-12-03T09:00:00',
      description: '停車時擦撞護欄',
      severity: 'low',
      status: 'reported',
    });

  assert.equal(incidentRes.status, 201);
  assert.equal(incidentRes.body.incidentType, 'minor_collision');
  assert.equal(incidentRes.body.status, 'reported');

  const maintenanceListRes = await request(app).get(`/api/vehicles/${vehicleRes.body.id}/maintenance`);
  assert.equal(maintenanceListRes.status, 200);
  assert.ok(maintenanceListRes.body.some((item) => item.description.includes('機油')));

  const mileageListRes = await request(app).get(`/api/vehicles/${vehicleRes.body.id}/mileage`);
  assert.equal(mileageListRes.status, 200);
  assert.ok(mileageListRes.body.some((item) => item.mileage === 12580));

  const incidentListRes = await request(app).get(`/api/vehicles/${vehicleRes.body.id}/incidents`);
  assert.equal(incidentListRes.status, 200);
  assert.ok(incidentListRes.body.some((item) => item.incidentType === 'minor_collision'));
});
