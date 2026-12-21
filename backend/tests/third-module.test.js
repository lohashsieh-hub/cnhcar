import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestAdminSession, grantTestDriverRole, logoutTestAdminSession, requestWithAdminSession as request } from './helpers.js';
import { app } from '../src/server.js';
import { initDb, closePool, query } from '../src/db.js';

const destinationCorrectionReason = '門診改至新院區';

test.before(async () => {
  process.env.NODE_ENV = 'test';
  await initDb();
  await query("DELETE FROM audit_logs WHERE entity_type='dispatch' AND notes=$1", [destinationCorrectionReason]);
  await query(`DELETE FROM audit_logs
    WHERE entity_type = 'dispatch'
      AND entity_id IN (
        SELECT entity_id FROM audit_logs
        WHERE entity_type = 'dispatch'
          AND details LIKE '%CANCEL-001%'
          AND details LIKE '%CANCEL-002%'
      )`);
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
  await query("DELETE FROM audit_logs WHERE entity_type='dispatch' AND notes=$1", [destinationCorrectionReason]);
  await query(`DELETE FROM audit_logs
    WHERE entity_type = 'dispatch'
      AND entity_id IN (
        SELECT entity_id FROM audit_logs
        WHERE entity_type = 'dispatch'
          AND details LIKE '%CANCEL-001%'
          AND details LIKE '%CANCEL-002%'
      )`);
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

test('assign a vehicle and driver to a request without conflicts', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'D-001',
    name: '交通管理室',
    unitType: 'department',
    status: 'active',
  });
  assert.equal(unitRes.status, 201, JSON.stringify(unitRes.body));

  const driverRes = await request(app).post('/api/persons').send({
    name: '林派車員',
    unitId: unitRes.body.id,
    phone: '0912345678',
    email: 'driver3@example.com',
    isDriver: true,
    selfDrivingEligible: false,
    status: 'active',
  });
  assert.equal(driverRes.status, 201, JSON.stringify(driverRes.body));
  const peopleRes = await request(app).get('/api/persons');
  assert.equal(peopleRes.body.find((person) => person.id === driverRes.body.id).is_eligible_driver, false);

  const vehicleRes = await request(app).post('/api/vehicles').send({
    plateNo: 'ABC-1234',
    vehicleNo: 'V-101',
    vehicleType: '8\u4eba\u5ea7',
    seats: 5,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });
  assert.equal(vehicleRes.status, 201, JSON.stringify(vehicleRes.body));

  const requestRes = await request(app).post('/api/requests').send({
    createdByPersonId: driverRes.body.id,
    actualDriverPersonId: driverRes.body.id,
    unitId: unitRes.body.id,
    bookingType: 'dispatch',
    requestCategory: 'official_business',
    businessReason: '巡檢',
    purpose: '巡檢',
    startTime: '2026-11-25T08:00:00',
    endTime: '2026-11-25T12:00:00',
    departureLocation: '總部',
    destination: '南港',
    passengerCount: 3,
    notes: '巡檢車',
  });
  assert.equal(requestRes.status, 201, JSON.stringify(requestRes.body));

  const pendingDispatches = await request(app).get('/api/dispatches');
  const pendingDispatch = pendingDispatches.body.find((dispatch) => Number(dispatch.requestId) === Number(requestRes.body.id));
  assert.ok(pendingDispatch, 'request should have a pending dispatch record');
  const dispatchRes = await request(app)
    .patch(`/api/dispatches/${pendingDispatch.id}/reassign`)
    .send({
      vehicleId: vehicleRes.body.id,
      driverPersonId: driverRes.body.id,
      scheduledStartTime: '2026-11-25T08:30:00',
      scheduledEndTime: '2026-11-25T11:30:00',
      notes: '按排巡檢任務',
    });

  assert.equal(dispatchRes.status, 200, JSON.stringify(dispatchRes.body));
  assert.equal(dispatchRes.body.requestId, requestRes.body.id);
  assert.equal(dispatchRes.body.vehicleId, vehicleRes.body.id);
  assert.equal(dispatchRes.body.driverPersonId, driverRes.body.id);
  assert.equal(dispatchRes.body.dispatchStatus, 'assigned');

  const correctionRes = await request(app)
    .patch(`/api/dispatches/${dispatchRes.body.id}/destination`)
    .send({ destination: '南港新院區', reason: destinationCorrectionReason });
  assert.equal(correctionRes.status, 200);

  const requestDetailRes = await request(app).get(`/api/requests/${requestRes.body.id}`);
  assert.equal(requestDetailRes.body.destinationChangeReason, destinationCorrectionReason);

  const dispatchesRes = await request(app).get('/api/dispatches');
  const correctedDispatch = dispatchesRes.body.find((item) => Number(item.id) === Number(dispatchRes.body.id));
  assert.equal(correctedDispatch.destinationChangeReason, destinationCorrectionReason);
  assert.equal(correctedDispatch.legs.find((leg) => leg.legType === 'outbound').destination, '南港新院區');
});

test('reject dispatch when the same vehicle or driver is already assigned in an overlapping time slot', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'D-002',
    name: '行政支援科',
    unitType: 'division',
    status: 'active',
  });

  const driverRes = await request(app).post('/api/persons').send({
    name: '王駕駛',
    unitId: unitRes.body.id,
    phone: '0977888999',
    email: 'driver4@example.com',
    isDriver: true,
    selfDrivingEligible: false,
    status: 'active',
  });
  await grantTestDriverRole(driverRes.body.id);

  const vehicleRes = await request(app).post('/api/vehicles').send({
    plateNo: 'XYZ-5678',
    vehicleNo: 'V-202',
    vehicleType: '\u5fa9\u5eb7\u5df4\u58eb',
    seats: 9,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });

  const firstRequestRes = await request(app).post('/api/requests').send({
    createdByPersonId: driverRes.body.id,
    actualDriverPersonId: driverRes.body.id,
    unitId: unitRes.body.id,
    bookingType: 'dispatch',
    purpose: '出勤接送',
    startTime: '2026-11-26T08:00:00',
    endTime: '2026-11-26T17:00:00',
    departureLocation: '總部',
    destination: '中山站',
    passengerCount: 4,
    notes: '接送任務',
  });

  const firstDispatchRes = await request(app)
    .post(`/api/requests/${firstRequestRes.body.id}/dispatch`)
    .send({
      vehicleId: vehicleRes.body.id,
      driverPersonId: driverRes.body.id,
      dispatchStatus: 'assigned',
      scheduledStartTime: '2026-11-26T09:00:00',
      scheduledEndTime: '2026-11-26T12:00:00',
      notes: '上午班次',
    });

  assert.equal(firstDispatchRes.status, 201);

  const secondRequestRes = await request(app).post('/api/requests').send({
    createdByPersonId: driverRes.body.id,
    actualDriverPersonId: driverRes.body.id,
    unitId: unitRes.body.id,
    bookingType: 'dispatch',
    purpose: '外勤',
    startTime: '2026-11-26T10:00:00',
    endTime: '2026-11-26T15:00:00',
    departureLocation: '總部',
    destination: '高雄',
    passengerCount: 2,
    notes: '重疊派車',
  });

  const conflictRes = await request(app)
    .post(`/api/requests/${secondRequestRes.body.id}/dispatch`)
    .send({
      vehicleId: vehicleRes.body.id,
      driverPersonId: driverRes.body.id,
      dispatchStatus: 'assigned',
      scheduledStartTime: '2026-11-26T10:30:00',
      scheduledEndTime: '2026-11-26T13:00:00',
      notes: '重疊時段',
    });

  assert.equal(conflictRes.status, 409);
  assert.match(conflictRes.body.message, /conflict|重疊|已被指派/i);
});

test('cancel a dispatch and reassign it to a new vehicle and driver', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'D-003',
    name: '調度支援室',
    unitType: 'department',
    status: 'active',
  });

  const originalDriverRes = await request(app).post('/api/persons').send({
    name: '張原駕駛',
    unitId: unitRes.body.id,
    phone: '0911222333',
    email: 'driver-original@example.com',
    isDriver: true,
    selfDrivingEligible: false,
    status: 'active',
  });
  await grantTestDriverRole(originalDriverRes.body.id);

  const replacementDriverRes = await request(app).post('/api/persons').send({
    name: '李替代駕駛',
    unitId: unitRes.body.id,
    phone: '0911222444',
    email: 'driver-replacement@example.com',
    isDriver: true,
    selfDrivingEligible: false,
    status: 'active',
  });
  await grantTestDriverRole(replacementDriverRes.body.id);

  const originalVehicleRes = await request(app).post('/api/vehicles').send({
    plateNo: 'CANCEL-001',
    vehicleNo: 'V-301',
    vehicleType: '\u96fb\u52d5\u8eca',
    seats: 5,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });

  const replacementVehicleRes = await request(app).post('/api/vehicles').send({
    plateNo: 'CANCEL-002',
    vehicleNo: 'V-302',
    vehicleType: '\u5fa9\u5eb7\u5df4\u58eb',
    seats: 9,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });

  const requestRes = await request(app).post('/api/requests').send({
    createdByPersonId: originalDriverRes.body.id,
    actualDriverPersonId: originalDriverRes.body.id,
    unitId: unitRes.body.id,
    bookingType: 'dispatch',
    purpose: '重排測試',
    startTime: '2026-11-30T08:00:00',
    endTime: '2026-11-30T12:00:00',
    departureLocation: '總部',
    destination: '中壢',
    passengerCount: 3,
    notes: '測試重排',
  });

  const dispatchRes = await request(app)
    .post(`/api/requests/${requestRes.body.id}/dispatch`)
    .send({
      vehicleId: originalVehicleRes.body.id,
      driverPersonId: originalDriverRes.body.id,
      dispatchStatus: 'assigned',
      scheduledStartTime: '2026-11-30T09:00:00',
      scheduledEndTime: '2026-11-30T11:00:00',
      notes: '原派車',
    });

  const cancelRes = await request(app)
    .post(`/api/dispatches/${dispatchRes.body.id}/cancel`)
    .send({ reason: '車輛維修排除' });

  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.body.dispatchStatus, 'cancelled');

  const reassignRes = await request(app)
    .patch(`/api/dispatches/${dispatchRes.body.id}/reassign`)
    .send({
      vehicleId: replacementVehicleRes.body.id,
      driverPersonId: replacementDriverRes.body.id,
      scheduledStartTime: '2026-11-30T09:30:00',
      scheduledEndTime: '2026-11-30T11:30:00',
      notes: '重排派車',
    });

  assert.equal(reassignRes.status, 200);
  assert.equal(reassignRes.body.dispatchStatus, 'assigned');
  assert.equal(reassignRes.body.vehicleId, replacementVehicleRes.body.id);
  assert.equal(reassignRes.body.driverPersonId, replacementDriverRes.body.id);

  const auditRes = await request(app).get('/api/audit-logs');
  const dispatchAudit = auditRes.body.filter((item) => item.entityType === 'dispatch' && Number(item.entityId) === Number(dispatchRes.body.id));
  assert.deepEqual(dispatchAudit.map((item) => item.action).sort(), ['cancel', 'reassign']);
  assert.ok(dispatchAudit.some((item) => item.details.includes('車輛維修排除')));
  assert.ok(dispatchAudit.some((item) => item.details.includes('CANCEL-001') && item.details.includes('CANCEL-002')));
  assert.ok(dispatchAudit.every((item) => item.actor.startsWith('test-admin-')));
});
