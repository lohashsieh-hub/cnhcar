import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestAdminSession, grantTestDriverRole, logoutTestAdminSession, requestWithAdminSession as request } from './helpers.js';
import { app } from '../src/server.js';
import { initDb, closePool, query } from '../src/db.js';

test.before(async () => {
  process.env.NODE_ENV = 'test';
  await initDb();
  await query('DELETE FROM notifications');
  await query('DELETE FROM driver_overtime_records');
  await query('DELETE FROM dispatches');
  await query('DELETE FROM travel_requests');
  await query('DELETE FROM driver_leave_requests');
  await query('DELETE FROM driver_leave_allowances');
  await query('DELETE FROM executions');
  await query('DELETE FROM accounts');
  await query('DELETE FROM vehicles');
  await query('DELETE FROM persons');
  await query('DELETE FROM units');
  await createTestAdminSession(app);
});

test.after(async () => {
  await logoutTestAdminSession(app);
  await query('DELETE FROM notifications');
  await query('DELETE FROM driver_overtime_records');
  await query('DELETE FROM dispatches');
  await query('DELETE FROM travel_requests');
  await query('DELETE FROM driver_leave_requests');
  await query('DELETE FROM driver_leave_allowances');
  await query('DELETE FROM executions');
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

  const startRes = await request(app)
    .post(`/api/dispatches/${dispatchRes.body.id}/execute`)
    .send({
      tripStatus: 'in_progress',
      startMileage: 10499,
      eventType: 'departed',
      message: '車輛已出發',
    });

  assert.equal(startRes.status, 201);
  assert.equal(startRes.body.tripStatus, 'in_progress');
  assert.equal(startRes.body.dispatchStatus, 'in_progress');
  assert.equal(startRes.body.startMileage, 10499);

  const notificationRes = await request(app).get('/api/notifications');
  assert.equal(notificationRes.status, 200);
  assert.ok(notificationRes.body.some((item) => item.message.includes('車輛已出發')));

  const endRes = await request(app)
    .post(`/api/dispatches/${dispatchRes.body.id}/execute`)
    .send({
      tripStatus: 'completed',
      endMileage: 10498,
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
  assert.equal(completedRes.body.distance, 46);

  const completedNotifications = await request(app).get('/api/notifications');
  assert.ok(completedNotifications.body.some((item) => item.message.includes('車輛已歸還')));
});

test('create an execution for up to two same-day active dispatch orders and allow mileage completion out of order', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'E-002',
    name: '執行單流程測試',
    unitType: 'department',
    status: 'active',
  });
  assert.equal(unitRes.status, 201, JSON.stringify(unitRes.body));
  const driverRes = await request(app).post('/api/persons').send({
    name: '執行單流程駕駛',
    unitId: unitRes.body.id,
    phone: '0911222333',
    email: 'execution-flow-driver@example.com',
    isDriver: true,
    selfDrivingEligible: false,
    status: 'active',
  });
  assert.equal(driverRes.status, 201, JSON.stringify(driverRes.body));
  await grantTestDriverRole(driverRes.body.id);
  const vehicleRes = await request(app).post('/api/vehicles').send({
    plateNo: 'EXE-2222',
    vehicleNo: 'V-404',
    vehicleType: '電動車',
    seats: 5,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });
  assert.equal(vehicleRes.status, 201, JSON.stringify(vehicleRes.body));

  const createDispatch = async (purpose, startTime, endTime) => {
    const requestRes = await request(app).post('/api/requests').send({
      createdByPersonId: driverRes.body.id,
      actualDriverPersonId: driverRes.body.id,
      unitId: unitRes.body.id,
      bookingType: 'dispatch',
      requestCategory: 'official_business',
      businessReason: purpose,
      purpose,
      startTime,
      endTime,
      departureLocation: '測試起點',
      destination: '測試目的地',
      passengerCount: 1,
    });
    assert.equal(requestRes.status, 201, JSON.stringify(requestRes.body));
    const dispatchRes = await query(`UPDATE dispatches SET vehicle_id=$1,driver_person_id=$2,dispatch_status='assigned',trip_status='assigned',
        scheduled_start_time=$3,scheduled_end_time=$4 WHERE request_id=$5 RETURNING id`,
    [vehicleRes.body.id,driverRes.body.id,startTime,endTime,requestRes.body.id]);
    assert.equal(dispatchRes.rows.length, 1);
    return { id: Number(dispatchRes.rows[0].id) };
  };
  const firstDispatch = await createDispatch('執行單流程測試一', '2026-12-20T08:00:00', '2026-12-20T09:00:00');
  const secondDispatch = await createDispatch('執行單流程測試二', '2026-12-20T10:00:00', '2026-12-20T11:00:00');
  const nextDayDispatch = await createDispatch('執行單流程測試三', '2026-12-21T08:00:00', '2026-12-21T09:00:00');

  const crossDayExecution = await request(app).post('/api/executions').send({
    dispatchIds: [firstDispatch.id, nextDayDispatch.id],
    vehicleId: vehicleRes.body.id,
    driverPersonId: driverRes.body.id,
  });
  assert.equal(crossDayExecution.status, 400);
  assert.equal(crossDayExecution.body.message, '同一筆執行單只能關聯同一天的派車單。');

  const tooManyDispatches = await request(app).post('/api/executions').send({
    dispatchIds: [firstDispatch.id, secondDispatch.id, nextDayDispatch.id],
    vehicleId: vehicleRes.body.id,
    driverPersonId: driverRes.body.id,
  });
  assert.equal(tooManyDispatches.status, 400);

  const sharedExecution = await request(app).post('/api/executions').send({
    dispatchIds: [firstDispatch.id, secondDispatch.id],
    vehicleId: vehicleRes.body.id,
    driverPersonId: driverRes.body.id,
  });
  assert.equal(sharedExecution.status, 201);
  assert.equal(sharedExecution.body.legs.length, 1);
  assert.deepEqual(sharedExecution.body.legs[0].dispatches.map((item) => item.id).sort(), [firstDispatch.id, secondDispatch.id].sort());
  assert.equal(sharedExecution.body.legs[0].dispatches.every((item) => item.requests.length > 0), true);

  const completed = await request(app).put(`/api/executions/${sharedExecution.body.id}/paper-record`).send({
    action: 'complete',
    legs: [{ id: sharedExecution.body.legs[0].id, vehicleId: vehicleRes.body.id, driverPersonId: driverRes.body.id }],
  });
  assert.equal(completed.status, 200);

  const overtimeForFirstDispatch = await request(app).post('/api/driver-overtime').send({
    driverPersonId: driverRes.body.id,
    overtimeType: '平日加班',
    workDate: '2026-12-20',
    startTime: '11:30',
    endTime: '12:00',
    hours: 0.5,
    reason: '接送甲住民加班',
    executionId: sharedExecution.body.id,
    dispatchId: firstDispatch.id,
  });
  assert.equal(overtimeForFirstDispatch.status, 201, JSON.stringify(overtimeForFirstDispatch.body));
  assert.equal(overtimeForFirstDispatch.body.dispatch_id, firstDispatch.id);
  assert.equal(overtimeForFirstDispatch.body.execution_id, sharedExecution.body.id);

  const overtimeForUnlinkedDispatch = await request(app).post('/api/driver-overtime').send({
    driverPersonId: driverRes.body.id,
    overtimeType: '平日加班',
    workDate: '2026-12-20',
    startTime: '11:30',
    endTime: '12:00',
    hours: 0.5,
    reason: '測試不相符派車單',
    executionId: sharedExecution.body.id,
    dispatchId: nextDayDispatch.id,
  });
  assert.equal(overtimeForUnlinkedDispatch.status, 400);

  const repeatedExecution = await request(app).post('/api/executions').send({
    dispatchIds: [firstDispatch.id],
    vehicleId: vehicleRes.body.id,
    driverPersonId: driverRes.body.id,
  });
  assert.equal(repeatedExecution.status, 400);
  assert.equal(repeatedExecution.body.message, '僅能將尚未結案且已安排的派車單加入執行單。');

  const earlyDispatch = await createDispatch('較早執行單', '2026-12-22T08:00:00', '2026-12-22T09:00:00');
  const lateDispatch = await createDispatch('較晚執行單', '2026-12-22T10:00:00', '2026-12-22T11:00:00');
  const createSingleDispatchExecution = async (dispatchId) => request(app).post('/api/executions').send({
    dispatchIds: [dispatchId],
    vehicleId: vehicleRes.body.id,
    driverPersonId: driverRes.body.id,
  });
  const earlyExecution = await createSingleDispatchExecution(earlyDispatch.id);
  const lateExecution = await createSingleDispatchExecution(lateDispatch.id);
  assert.equal(earlyExecution.status, 201);
  assert.equal(lateExecution.status, 201);

  const finishExecution = (execution, startMileage, endMileage) => request(app)
    .put(`/api/executions/${execution.body.id}/paper-record`)
    .send({
      action: 'complete',
      legs: [{
        id: execution.body.legs[0].id,
        vehicleId: vehicleRes.body.id,
        driverPersonId: driverRes.body.id,
        startMileage,
        endMileage,
      }],
    });
  const laterFinishedFirst = await finishExecution(lateExecution, 55510, 55519);
  assert.equal(laterFinishedFirst.status, 200);
  const earlierFinishedSecond = await finishExecution(earlyExecution, 55500, 55509);
  assert.equal(earlierFinishedSecond.status, 200);
  assert.equal(earlierFinishedSecond.body.legs[0].startMileage, 55500);
});
