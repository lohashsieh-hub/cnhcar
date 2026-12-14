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
  await query('DELETE FROM executions');
  await query('DELETE FROM dispatches');
  await query('DELETE FROM travel_requests');
  await query('DELETE FROM driver_leave_requests');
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
  await query('DELETE FROM driver_overtime_records');
  await query('DELETE FROM executions');
  await query('DELETE FROM dispatches');
  await query('DELETE FROM travel_requests');
  await query('DELETE FROM driver_leave_requests');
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
    requestCategory: 'official_business',
    purpose: '市區巡檢',
    startTime: '2026-11-27T08:00:00',
    endTime: '2026-11-27T12:00:00',
    departureLocation: '總部',
    destination: '議會',
    passengerCount: 2,
    notes: '巡檢任務',
  });

  const dispatchRes = await query(
    `UPDATE dispatches SET vehicle_id=$1,driver_person_id=$2,dispatch_status='assigned',trip_status='assigned',
       scheduled_start_time=$3,scheduled_end_time=$4 WHERE request_id=$5 RETURNING id`,
    [vehicleRes.body.id, driverRes.body.id, '2026-11-27T08:30:00', '2026-11-27T11:30:00', requestRes.body.id],
  );
  const dispatchId = Number(dispatchRes.rows[0].id);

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
    .post(`/api/dispatches/${dispatchId}/execute`)
    .send({ tripStatus: 'in_progress' });
  assert.equal(missingStartMileage.status, 400, JSON.stringify(missingStartMileage.body));

  const startRes = await request(app)
    .post(`/api/dispatches/${dispatchId}/execute`)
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
    .post(`/api/dispatches/${dispatchId}/execute`)
    .send({
      tripStatus: 'completed',
      endMileage: 10498,
      eventType: 'returned',
      message: '車輛已歸還',
    });

  assert.equal(endRes.status, 400, JSON.stringify(endRes.body));

  const completedRes = await request(app)
    .post(`/api/dispatches/${dispatchId}/execute`)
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

test('create same-day execution legs for multiple dispatch orders and allocate paper-record values per dispatch', async () => {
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
    const date = startTime.slice(0, 10);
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
      legs: [
        { legType: 'outbound', startTime, endTime, departureLocation: '測試起點', destination: '測試目的地' },
        { legType: 'return', startTime: `${date}T15:00:00`, endTime: `${date}T16:00:00`, departureLocation: '測試目的地', destination: '測試起點' },
      ],
      passengerCount: 1,
    });
    assert.equal(requestRes.status, 201, JSON.stringify(requestRes.body));
    const dispatchRes = await query(`UPDATE dispatches SET vehicle_id=$1,driver_person_id=$2,dispatch_status='assigned',trip_status='assigned',
        scheduled_start_time=$3,scheduled_end_time=$4 WHERE request_id=$5 RETURNING id`,
    [vehicleRes.body.id,driverRes.body.id,startTime,endTime,requestRes.body.id]);
    assert.equal(dispatchRes.rows.length, 1);
    const id = Number(dispatchRes.rows[0].id);
    const dispatchLegs = await query('SELECT id,leg_type FROM dispatch_legs WHERE dispatch_id=$1 ORDER BY id', [id]);
    return {
      id,
      outboundLegId: Number(dispatchLegs.rows.find((row) => row.leg_type === 'outbound').id),
      returnLegId: Number(dispatchLegs.rows.find((row) => row.leg_type === 'return').id),
    };
  };
  const firstDispatch = await createDispatch('執行單流程測試一', '2026-12-20T08:00:00', '2026-12-20T09:00:00');
  const secondDispatch = await createDispatch('執行單流程測試二', '2026-12-20T10:00:00', '2026-12-20T11:00:00');
  const thirdDispatch = await createDispatch('執行單流程測試三', '2026-12-20T12:00:00', '2026-12-20T13:00:00');
  const nextDayDispatch = await createDispatch('執行單流程測試三', '2026-12-21T08:00:00', '2026-12-21T09:00:00');

  const crossDayExecution = await request(app).post('/api/executions').send({
    dispatchIds: [firstDispatch.id, nextDayDispatch.id],
    vehicleId: vehicleRes.body.id,
    driverPersonId: driverRes.body.id,
  });
  assert.equal(crossDayExecution.status, 400);
  assert.equal(crossDayExecution.body.message, '同一筆執行單只能關聯同一天的派車單。');

  const tooManyDispatches = await request(app).post('/api/executions').send({
    dispatchIds: [firstDispatch.id, secondDispatch.id, thirdDispatch.id],
    vehicleId: vehicleRes.body.id,
    driverPersonId: driverRes.body.id,
  });
  assert.equal(tooManyDispatches.status, 400);

  const sharedExecution = await request(app).post('/api/executions').send({
    dispatchLegIds: [firstDispatch.outboundLegId, secondDispatch.outboundLegId, thirdDispatch.outboundLegId],
    vehicleId: vehicleRes.body.id,
    driverPersonId: driverRes.body.id,
  });
  assert.equal(sharedExecution.status, 201);
  assert.equal(sharedExecution.body.legs.length, 1);
  assert.deepEqual(sharedExecution.body.legs[0].dispatches.map((item) => item.id).sort(), [firstDispatch.id, secondDispatch.id, thirdDispatch.id].sort());
  assert.equal(sharedExecution.body.legs[0].dispatches.every((item) => item.requests.length > 0), true);

  const outboundCompleted = await request(app).put(`/api/executions/${sharedExecution.body.id}/paper-record`).send({
    action: 'complete',
    legs: [{
      id: sharedExecution.body.legs[0].id,
      vehicleId: vehicleRes.body.id,
      driverPersonId: driverRes.body.id,
      actualTime: '08:00-13:00',
      startMileage: 55500,
      endMileage: 55509,
      transportFee: 100,
      dispatchRecords: [
        { dispatchId: firstDispatch.id, fuelLiters: '', mileageOwner: false },
        { dispatchId: secondDispatch.id, fuelLiters: '', mileageOwner: true },
        { dispatchId: thirdDispatch.id, fuelLiters: 4.5, mileageOwner: false },
      ],
    }],
  });
  assert.equal(outboundCompleted.status, 200, JSON.stringify(outboundCompleted.body));

  const roundTripExecution = await request(app).post('/api/executions').send({
    dispatchLegGroups: {
      outbound: [firstDispatch.outboundLegId, secondDispatch.outboundLegId, thirdDispatch.outboundLegId],
      return: [firstDispatch.outboundLegId, thirdDispatch.outboundLegId],
    },
    vehicleId: vehicleRes.body.id,
    driverPersonId: driverRes.body.id,
  });
  assert.equal(roundTripExecution.status, 201, JSON.stringify(roundTripExecution.body));
  assert.equal(roundTripExecution.body.id, sharedExecution.body.id);
  assert.equal(roundTripExecution.body.status, 'in_progress');
  assert.deepEqual(roundTripExecution.body.legs.map((leg) => leg.legType), ['outbound', 'return']);
  assert.deepEqual(roundTripExecution.body.legs[1].dispatches.map((item) => item.id).sort(), [firstDispatch.id, thirdDispatch.id].sort());

  const completed = await request(app).put(`/api/executions/${roundTripExecution.body.id}/paper-record`).send({
    action: 'complete',
    legs: [
      {
        id: roundTripExecution.body.legs[0].id,
        vehicleId: vehicleRes.body.id,
        driverPersonId: driverRes.body.id,
        actualTime: '08:00-13:00',
        startMileage: 55500,
        endMileage: 55509,
        transportFee: 100,
        dispatchRecords: [
          { dispatchId: firstDispatch.id, fuelLiters: '', mileageOwner: false },
          { dispatchId: secondDispatch.id, fuelLiters: '', mileageOwner: true },
          { dispatchId: thirdDispatch.id, fuelLiters: 4.5, mileageOwner: false },
        ],
      },
      {
        id: roundTripExecution.body.legs[1].id,
        vehicleId: vehicleRes.body.id,
        driverPersonId: driverRes.body.id,
        actualTime: '08:00-13:00',
        startMileage: '',
        endMileage: '',
        transportFee: 40,
        dispatchRecords: [
          { dispatchId: firstDispatch.id, fuelLiters: '', mileageOwner: false },
          { dispatchId: thirdDispatch.id, fuelLiters: '', mileageOwner: false },
        ],
      },
    ],
  });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  const allocatedFees = await query(
    `SELECT el.leg_type,dl.dispatch_id,SUM(eld.transport_fee) AS transport_fee
     FROM execution_legs el
     JOIN execution_leg_dispatches eld ON eld.execution_leg_id=el.id AND eld.active=TRUE
     JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
     WHERE el.execution_id=$1 GROUP BY el.leg_type,dl.dispatch_id ORDER BY el.leg_type,dl.dispatch_id`,
    [roundTripExecution.body.id],
  );
  assert.deepEqual(allocatedFees.rows.map((row) => [row.leg_type, Number(row.dispatch_id), Number(row.transport_fee)]), [
    ['outbound', firstDispatch.id, 33.34],
    ['outbound', secondDispatch.id, 33.33],
    ['outbound', thirdDispatch.id, 33.33],
    ['return', firstDispatch.id, 20],
    ['return', thirdDispatch.id, 20],
  ]);
  const savedAllocation = await query(
    `SELECT mileage_dispatch_leg_id,fuel_dispatch_leg_id,fuel_liters
     FROM execution_legs WHERE execution_id=$1 AND leg_type='outbound'`,
    [roundTripExecution.body.id],
  );
  assert.equal(Number(savedAllocation.rows[0].mileage_dispatch_leg_id), secondDispatch.outboundLegId);
  assert.equal(Number(savedAllocation.rows[0].fuel_dispatch_leg_id), thirdDispatch.outboundLegId);
  assert.equal(Number(savedAllocation.rows[0].fuel_liters), 4.5);

  const overtimeForFirstDispatch = await request(app).post('/api/driver-overtime').send({
    driverPersonId: driverRes.body.id,
    overtimeType: '平日加班',
    workDate: '2026-12-20',
    startTime: '11:30',
    endTime: '12:00',
    hours: 0.5,
    reason: '接送甲住民加班',
    executionId: roundTripExecution.body.id,
    dispatchId: firstDispatch.id,
  });
  assert.equal(overtimeForFirstDispatch.status, 201, JSON.stringify(overtimeForFirstDispatch.body));
  assert.equal(overtimeForFirstDispatch.body.dispatch_id, firstDispatch.id);
  assert.equal(overtimeForFirstDispatch.body.execution_id, roundTripExecution.body.id);

  const overtimeForUnlinkedDispatch = await request(app).post('/api/driver-overtime').send({
    driverPersonId: driverRes.body.id,
    overtimeType: '平日加班',
    workDate: '2026-12-20',
    startTime: '11:30',
    endTime: '12:00',
    hours: 0.5,
    reason: '測試不相符派車單',
    executionId: roundTripExecution.body.id,
    dispatchId: nextDayDispatch.id,
  });
  assert.equal(overtimeForUnlinkedDispatch.status, 400);

  const repeatedExecution = await request(app).post('/api/executions').send({
    dispatchLegIds: [firstDispatch.outboundLegId],
    vehicleId: vehicleRes.body.id,
    driverPersonId: driverRes.body.id,
  });
  assert.equal(repeatedExecution.status, 400);
  assert.equal(repeatedExecution.body.message, '部分派車行程已關聯執行單，請重新整理後再試。');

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
        actualTime: '08:00-09:00',
        transportFee: 0,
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

test('create separate execution records for each trip and calculate editable per-dispatch fees', async () => {
  const unitRes = await request(app).post('/api/units').send({
    code: 'E-003',
    name: '分趟共乘流程測試',
    unitType: 'department',
    status: 'active',
  });
  assert.equal(unitRes.status, 201, JSON.stringify(unitRes.body));
  const driverRes = await request(app).post('/api/persons').send({
    name: '分趟流程駕駛',
    unitId: unitRes.body.id,
    phone: '0911333444',
    email: 'trip-flow-driver@example.com',
    isDriver: true,
    selfDrivingEligible: false,
    status: 'active',
  });
  assert.equal(driverRes.status, 201, JSON.stringify(driverRes.body));
  await grantTestDriverRole(driverRes.body.id);
  const vehicleRes = await request(app).post('/api/vehicles').send({
    plateNo: 'TRP-3333',
    vehicleNo: 'V-405',
    vehicleType: '電動車',
    seats: 5,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });
  assert.equal(vehicleRes.status, 201, JSON.stringify(vehicleRes.body));

  const createDispatch = async (residentName, startTime) => {
    const date = startTime.slice(0, 10);
    const requestRes = await request(app).post('/api/requests').send({
      createdByPersonId: driverRes.body.id,
      actualDriverPersonId: driverRes.body.id,
      unitId: unitRes.body.id,
      bookingType: 'dispatch',
      requestCategory: 'official_business',
      businessReason: `接送${residentName}`,
      purpose: `接送${residentName}`,
      residentName,
      caseNo: `${residentName}-001`,
      startTime,
      endTime: `${date}T09:00:00`,
      departureLocation: '中心',
      destination: '醫療院所',
      legs: [
        { legType: 'outbound', startTime, endTime: `${date}T09:00:00`, departureLocation: '中心', destination: '醫療院所' },
        { legType: 'return', startTime: `${date}T15:00:00`, endTime: `${date}T16:00:00`, departureLocation: '醫療院所', destination: '中心' },
      ],
      passengerCount: 1,
    });
    assert.equal(requestRes.status, 201, JSON.stringify(requestRes.body));
    const dispatch = await query(
      `UPDATE dispatches SET vehicle_id=$1,driver_person_id=$2,dispatch_status='assigned',trip_status='assigned',
         scheduled_start_time=$3,scheduled_end_time=$4 WHERE request_id=$5 RETURNING id`,
      [vehicleRes.body.id,driverRes.body.id,startTime,`${date}T09:00:00`,requestRes.body.id],
    );
    return Number(dispatch.rows[0].id);
  };
  const firstDispatchId = await createDispatch('蔣金葉', '2026-12-23T08:00:00');
  const secondDispatchId = await createDispatch('李白', '2026-12-23T08:15:00');
  const vehicleId = Number(vehicleRes.body.id);
  const driverId = Number(driverRes.body.id);

  const firstTrip = await request(app).post('/api/executions').send({
    tripDispatchIds: [firstDispatchId, secondDispatchId],
    vehicleId,
    driverPersonId: driverId,
  });
  assert.equal(firstTrip.status, 201, JSON.stringify(firstTrip.body));
  assert.equal(firstTrip.body.legs.length, 1);
  assert.deepEqual(firstTrip.body.legs[0].dispatches.map((item) => item.executionSlotNo), [1, 1]);
  const completeTrip = (execution, records, startMileage, endMileage, actualTime) => request(app)
    .put(`/api/executions/${execution.body.id}/paper-record`)
    .send({
      action: 'complete',
      legs: [{
        id: execution.body.legs[0].id,
        vehicleId,
        driverPersonId: driverId,
        actualTime,
        startMileage,
        endMileage,
        dispatchRecords: records,
      }],
    });
  const firstCompleted = await completeTrip(firstTrip, [
    { dispatchId: firstDispatchId, baseTransportFee: 200, transportFeeOverride: '', fuelLiters: '', mileageOwner: false },
    { dispatchId: secondDispatchId, baseTransportFee: 200, transportFeeOverride: '', fuelLiters: '', mileageOwner: true },
  ], 70000, 70007, '08:00-09:00');
  assert.equal(firstCompleted.status, 200, JSON.stringify(firstCompleted.body));

  const secondTrip = await request(app).post('/api/executions').send({
    tripDispatchIds: [firstDispatchId],
    vehicleId,
    driverPersonId: driverId,
  });
  assert.equal(secondTrip.status, 201, JSON.stringify(secondTrip.body));
  assert.notEqual(secondTrip.body.id, firstTrip.body.id);
  assert.equal(secondTrip.body.legs[0].dispatches[0].executionSlotNo, 2);
  const secondCompleted = await completeTrip(secondTrip, [
    { dispatchId: firstDispatchId, baseTransportFee: 200, transportFeeOverride: '', fuelLiters: 4.5, mileageOwner: true },
  ], 70100, 70110, '14:00-15:00');
  assert.equal(secondCompleted.status, 200, JSON.stringify(secondCompleted.body));

  const firstTripDetails = await request(app).get('/api/executions');
  const firstRecord = firstTripDetails.body.find((item) => Number(item.id) === Number(firstTrip.body.id));
  const secondRecord = firstTripDetails.body.find((item) => Number(item.id) === Number(secondTrip.body.id));
  const firstDispatchRow = firstRecord.legs[0].dispatches.find((item) => Number(item.id) === firstDispatchId);
  const secondDispatchRow = firstRecord.legs[0].dispatches.find((item) => Number(item.id) === secondDispatchId);
  const secondTripDispatchRow = secondRecord.legs[0].dispatches[0];
  assert.equal(Number(firstDispatchRow.transportFee), 50);
  assert.equal(Number(firstDispatchRow.estimatedTransportFee), 150);
  assert.equal(Number(secondDispatchRow.transportFee), 100);
  assert.equal(Number(secondDispatchRow.estimatedTransportFee), 100);
  assert.equal(firstDispatchRow.mileage, null);
  assert.equal(secondDispatchRow.mileage, 7);
  assert.equal(secondTripDispatchRow.mileage, 10);
  assert.equal(Number(secondTripDispatchRow.fuelLiters), 4.5);

  const savedFees = await query(
    `SELECT d.id,d.transport_fee_base,d.transport_fee_override,SUM(eld.transport_fee) AS total_fee
     FROM dispatches d JOIN dispatch_legs dl ON dl.dispatch_id=d.id AND dl.leg_type='outbound'
     JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE
     WHERE d.id=ANY($1::int[]) GROUP BY d.id ORDER BY d.id`,
    [[firstDispatchId,secondDispatchId]],
  );
  assert.deepEqual(savedFees.rows.map((row) => [Number(row.id), Number(row.transport_fee_base), row.transport_fee_override, Number(row.total_fee)]), [
    [firstDispatchId, 200, null, 150],
    [secondDispatchId, 200, null, 100],
  ]);

  const overrideResponse = await request(app).put(`/api/executions/${secondTrip.body.id}/paper-record`).send({
    action: 'draft',
    legs: [{
      id: secondTrip.body.legs[0].id,
      vehicleId,
      driverPersonId: driverId,
      actualTime: '14:00-15:00',
      startMileage: 70100,
      endMileage: 70110,
      dispatchRecords: [{
        dispatchId: firstDispatchId,
        baseTransportFee: 200,
        transportFeeOverride: 160,
        fuelLiters: 4.5,
        mileageOwner: true,
      }],
    }],
  });
  assert.equal(overrideResponse.status, 200, JSON.stringify(overrideResponse.body));
  const overriddenExecutions = await request(app).get('/api/executions');
  const overriddenFirstTrip = overriddenExecutions.body.find((item) => Number(item.id) === Number(firstTrip.body.id));
  const overriddenSecondTrip = overriddenExecutions.body.find((item) => Number(item.id) === Number(secondTrip.body.id));
  assert.equal(Number(overriddenFirstTrip.legs[0].dispatches.find((item) => Number(item.id) === firstDispatchId).transportFee), 80);
  assert.equal(Number(overriddenSecondTrip.legs[0].dispatches[0].transportFee), 80);
  assert.equal(Number(overriddenSecondTrip.legs[0].dispatches[0].transportFeeOverride), 160);
});
