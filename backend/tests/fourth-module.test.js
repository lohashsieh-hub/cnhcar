import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestAdminSession, grantTestDriverRole, logoutTestAdminSession, requestWithAdminSession as request } from './helpers.js';
import { app } from '../src/server.js';
import { initDb, closePool, query } from '../src/db.js';

test.before(async () => {
  process.env.NODE_ENV = 'test';
  await initDb();
  await query('DELETE FROM notifications');
  await query("DELETE FROM daily_document_counters WHERE document_type IN ('G','F')");
  await query('DELETE FROM daily_itineraries');
  await query('DELETE FROM official_workday_calendar');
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
  await query('DELETE FROM daily_itineraries');
  await query('DELETE FROM official_workday_calendar');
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
  assert.match(requestRes.body.requestNo, /^A\d{3}-0001$/);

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

test('reject obsolete grouped-leg execution creation payloads', async () => {
  const response = await request(app).post('/api/executions').send({
    dispatchLegGroups: { outbound: [1], return: [2] },
    vehicleId: 1,
  });
  assert.equal(response.status, 400);
  assert.equal(response.body.message, '僅支援新版單趟執行單格式。');
});

test('validates and saves all four daily daycare itinerary templates', async () => {
  const unit = await request(app).post('/api/units').send({
    code: 'SW-01',
    name: '社工科',
    unitType: 'department',
    status: 'active',
  });
  assert.equal(unit.status, 201, JSON.stringify(unit.body));

  const driver = await request(app).post('/api/persons').send({
    name: '日照固定駕駛',
    unitId: unit.body.id,
    phone: '0911222333',
    email: 'daily-driver@example.com',
    isDriver: true,
    selfDrivingEligible: false,
    status: 'active',
  });
  assert.equal(driver.status, 201, JSON.stringify(driver.body));
  await grantTestDriverRole(driver.body.id);

  const vehicle = await request(app).post('/api/vehicles').send({
    plateNo: 'DAY-0001',
    vehicleNo: 'DAY-01',
    vehicleType: '1+12人座中巴',
    seats: 13,
    ownerUnitId: unit.body.id,
    status: 'available',
  });
  assert.equal(vehicle.status, 201, JSON.stringify(vehicle.body));
  const secondVehicle = await request(app).post('/api/vehicles').send({
    plateNo: 'DAY-0002',
    vehicleNo: 'DAY-02',
    vehicleType: '2+8人座中巴',
    seats: 10,
    ownerUnitId: unit.body.id,
    status: 'available',
  });
  assert.equal(secondVehicle.status, 201, JSON.stringify(secondVehicle.body));

  const invalid = await request(app).put('/api/daily-itinerary-templates/pickup/1').send({
    scheduledStartTime: '09:00',
    scheduledEndTime: '08:00',
    vehicleId: vehicle.body.id,
    driverPersonId: driver.body.id,
  });
  assert.equal(invalid.status, 400);

  const firstPickup = await request(app).put('/api/daily-itinerary-templates/pickup/1').send({
    scheduledStartTime: '15:00',
    scheduledEndTime: '16:00',
    vehicleId: vehicle.body.id,
    driverPersonId: driver.body.id,
  });
  assert.equal(firstPickup.status, 200, JSON.stringify(firstPickup.body));
  assert.deepEqual(
    [firstPickup.body.tripType, Number(firstPickup.body.slotNo), firstPickup.body.scheduledStartTime, firstPickup.body.scheduledEndTime, Number(firstPickup.body.vehicleId), Number(firstPickup.body.driverPersonId)],
    ['pickup', 1, '15:00', '16:00', vehicle.body.id, driver.body.id],
  );
  const duplicatePickupVehicle = await request(app).put('/api/daily-itinerary-templates/pickup/2').send({
    scheduledStartTime: '08:20',
    scheduledEndTime: '09:30',
    vehicleId: vehicle.body.id,
    driverPersonId: driver.body.id,
  });
  assert.equal(duplicatePickupVehicle.status, 400);

  const secondPickup = await request(app).put('/api/daily-itinerary-templates/pickup/2').send({
    scheduledStartTime: '15:30',
    scheduledEndTime: '16:30',
    vehicleId: secondVehicle.body.id,
    driverPersonId: driver.body.id,
  });
  assert.equal(secondPickup.status, 200, JSON.stringify(secondPickup.body));
  const firstDropoff = await request(app).put('/api/daily-itinerary-templates/dropoff/1').send({
    scheduledStartTime: '08:00',
    scheduledEndTime: '09:00',
    vehicleId: vehicle.body.id,
    driverPersonId: driver.body.id,
  });
  assert.equal(firstDropoff.status, 200, JSON.stringify(firstDropoff.body));
  const secondDropoff = await request(app).put('/api/daily-itinerary-templates/dropoff/2').send({
    scheduledStartTime: '08:10',
    scheduledEndTime: '09:10',
    vehicleId: secondVehicle.body.id,
    driverPersonId: driver.body.id,
  });
  assert.equal(secondDropoff.status, 200, JSON.stringify(secondDropoff.body));

  const listed = await request(app).get('/api/daily-itinerary-templates');
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.equal(listed.body.length, 4);
  assert.deepEqual(
    listed.body.map((template) => [template.tripType, Number(template.slotNo)]),
    [['dropoff', 1], ['dropoff', 2], ['pickup', 1], ['pickup', 2]],
  );
  assert.deepEqual(
    [secondPickup.body.tripType, Number(secondPickup.body.slotNo), Number(secondPickup.body.vehicleId)],
    ['pickup', 2, secondVehicle.body.id],
  );

  const today = (await query("SELECT to_char((NOW() AT TIME ZONE 'Asia/Taipei')::date,'YYYY-MM-DD') AS date")).rows[0].date;
  await query(
    `INSERT INTO official_workday_calendar
       (work_date,is_workday,official_is_workday,official_note)
     VALUES ($1::date,TRUE,TRUE,'測試上班日')`,
    [today],
  );
  const generated = await request(app).patch(`/api/daily-itinerary-calendar/${today}`).send({
    isWorkday: true,
    note: '',
  });
  assert.equal(generated.status, 200, JSON.stringify(generated.body));

  const generatedRequests = await query(
    `SELECT request_no,daily_itinerary_type,daily_itinerary_no,
       to_char(start_time,'HH24:MI') AS start_time
     FROM travel_requests
     WHERE daily_itinerary_type IS NOT NULL
     ORDER BY start_time,daily_itinerary_no`,
  );
  assert.deepEqual(
    generatedRequests.rows.map((row) => [row.daily_itinerary_type, Number(row.daily_itinerary_no), row.start_time]),
    [['dropoff', 1, '08:00'], ['dropoff', 2, '08:10'], ['pickup', 1, '15:00'], ['pickup', 2, '15:30']],
  );
  const sequenceNumbers = generatedRequests.rows.map((row) => Number(row.request_no.split('-')[1]));
  assert.deepEqual(sequenceNumbers, [5000, 5001, 5002, 5003]);
  assert.ok(generatedRequests.rows.every((row) => /^A\d{3}-\d{4}$/.test(row.request_no)));

  const generalRequest = await request(app).post('/api/requests').send({
    unitId: unit.body.id,
    bookingType: 'dispatch',
    purpose: '一般號段續編測試',
    startTime: `${today}T06:00:00`,
    endTime: `${today}T07:00:00`,
    departureLocation: '中心',
    destination: '測試目的地',
  });
  assert.equal(generalRequest.status, 201, JSON.stringify(generalRequest.body));
  assert.match(generalRequest.body.requestNo, /^A\d{3}-0002$/);
});

test('create separate execution records and preserve each paper fee per dispatch and trip', async () => {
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
  const institutionRes = await request(app).post('/api/medical-institutions').send({
    name: `分趟共乘流程測試院所-${Date.now()}`,
  });
  assert.equal(institutionRes.status, 201, JSON.stringify(institutionRes.body));

  const createDispatch = async (residentName, startTime, includeReturn = true) => {
    const date = startTime.slice(0, 10);
    const requestRes = await request(app).post('/api/requests').send({
      createdByPersonId: driverRes.body.id,
      actualDriverPersonId: driverRes.body.id,
      unitId: unitRes.body.id,
      bookingType: 'dispatch',
      requestCategory: 'outpatient',
      businessReason: `接送${residentName}`,
      purpose: `接送${residentName}`,
      residentName,
      caseNo: `${residentName}-001`,
      medicalInstitutionId: institutionRes.body.id,
      paymentType: 'public',
      startTime,
      endTime: `${date}T09:00:00`,
      departureLocation: '中心',
      destination: '醫療院所',
      legs: [
        { legType: 'outbound', startTime, endTime: `${date}T09:00:00`, departureLocation: '中心', destination: '醫療院所' },
        ...(includeReturn ? [
          { legType: 'return', startTime: `${date}T15:00:00`, endTime: `${date}T16:00:00`, departureLocation: '醫療院所', destination: '中心' },
        ] : []),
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
  const secondDispatchId = await createDispatch('李白', '2026-12-23T08:15:00', false);
  const thirdDispatchId = await createDispatch('林慧', '2026-12-23T08:30:00', false);
  const vehicleId = Number(vehicleRes.body.id);
  const driverId = Number(driverRes.body.id);

  const outOfOrderTrip = await request(app).post('/api/executions').send({
    tripDispatchIds: [firstDispatchId],
    primaryDispatchId: firstDispatchId,
    executionSlotNo: 2,
    vehicleId,
    driverPersonId: driverId,
  });
  assert.equal(outOfOrderTrip.status, 400);
  assert.equal(outOfOrderTrip.body.message, '請先建立執行單號 1。');

  let firstTrip = await request(app).post('/api/executions').send({
    tripDispatchIds: [firstDispatchId],
    primaryDispatchId: firstDispatchId,
    executionSlotNo: 1,
    vehicleId,
    driverPersonId: driverId,
  });
  assert.equal(firstTrip.status, 201, JSON.stringify(firstTrip.body));
  assert.equal(firstTrip.body.legs.length, 1);
  assert.equal(firstTrip.body.legs[0].dispatches.length, 1);
  const firstTripCarpool = await request(app).post(`/api/executions/${firstTrip.body.id}/dispatches`).send({
    dispatchId: secondDispatchId,
    executionSlotNo: 1,
  });
  assert.equal(firstTripCarpool.status, 201, JSON.stringify(firstTripCarpool.body));
  firstTrip = { body: firstTripCarpool.body };
  assert.deepEqual(firstTrip.body.legs[0].dispatches.map((item) => item.executionSlotNo), [1, 1]);
  const mismatchedCarpoolSlot = await request(app).post(`/api/executions/${firstTrip.body.id}/dispatches`).send({
    dispatchId: thirdDispatchId,
    executionSlotNo: 2,
  });
  assert.equal(mismatchedCarpoolSlot.status, 409);
  assert.equal(mismatchedCarpoolSlot.body.message, '此派車單需依序建立執行單號 1，不能直接關聯為 2。');
  const thirdDispatchSlotCount = await query(
    `SELECT COUNT(*)::int AS total
     FROM execution_leg_dispatches eld
     JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
     WHERE dl.dispatch_id=$1 AND eld.active=TRUE`,
    [thirdDispatchId],
  );
  assert.equal(thirdDispatchSlotCount.rows[0].total, 0);
  const duplicateCarpool = await request(app).post(`/api/executions/${firstTrip.body.id}/dispatches`).send({
    dispatchId: secondDispatchId,
  });
  assert.equal(duplicateCarpool.status, 409);
  assert.equal(duplicateCarpool.body.message, '此派車單已加入本趟執行單。');
  const incompletePaperRecord = await request(app)
    .put(`/api/executions/${firstTrip.body.id}/paper-record`)
    .send({
      action: 'complete',
      legs: [{
        id: firstTrip.body.legs[0].id,
        vehicleId,
        driverPersonId: driverId,
        actualTime: '08:00-09:00',
        startMileage: 70000,
        endMileage: 70007,
        dispatchRecords: [{
          dispatchId: firstDispatchId,
          transportFee: 50,
          fuelLiters: '',
          mileageOwner: true,
        }],
      }],
    });
  assert.equal(incompletePaperRecord.status, 400);
  assert.equal(incompletePaperRecord.body.message, '每張關聯派車單都必須各有一筆回填資料。');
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
    { dispatchId: firstDispatchId, transportFee: 50, fuelLiters: '', mileageOwner: false },
    { dispatchId: secondDispatchId, transportFee: 0, fuelLiters: '', mileageOwner: true },
  ], 70000, 70007, '08:00-09:00');
  assert.equal(firstCompleted.status, 200, JSON.stringify(firstCompleted.body));
  const secondDispatchCompletedAfterFirstTrip = await query(
    'SELECT dispatch_status FROM dispatches WHERE id=$1',
    [secondDispatchId],
  );
  assert.equal(secondDispatchCompletedAfterFirstTrip.rows[0].dispatch_status, 'completed');

  const duplicateSlot = await request(app).post('/api/executions').send({
    tripDispatchIds: [firstDispatchId],
    primaryDispatchId: firstDispatchId,
    executionSlotNo: 1,
    vehicleId,
    driverPersonId: driverId,
  });
  assert.equal(duplicateSlot.status, 400);
  assert.match(duplicateSlot.body.message, /執行單號 1 已建立/);

  const mismatchedTripSlots = await request(app).post('/api/executions').send({
    tripDispatchIds: [firstDispatchId, thirdDispatchId],
    primaryDispatchId: firstDispatchId,
    executionSlotNo: 2,
    vehicleId,
    driverPersonId: driverId,
  });
  assert.equal(mismatchedTripSlots.status, 400);
  assert.equal(mismatchedTripSlots.body.message, '同一趟共乘的派車單必須建立相同的執行單號 2，請先建立各自前一筆執行單。');

  let secondTrip = await request(app).post('/api/executions').send({
    tripDispatchIds: [firstDispatchId],
    primaryDispatchId: firstDispatchId,
    executionSlotNo: 2,
    vehicleId,
    driverPersonId: driverId,
  });
  assert.equal(secondTrip.status, 201, JSON.stringify(secondTrip.body));
  assert.notEqual(secondTrip.body.id, firstTrip.body.id);
  assert.equal(secondTrip.body.legs[0].dispatches[0].executionSlotNo, 2);
  const secondTripCarpool = await request(app).post(`/api/executions/${secondTrip.body.id}/dispatches`).send({
    dispatchId: thirdDispatchId,
    executionSlotNo: 1,
  });
  assert.equal(secondTripCarpool.status, 201, JSON.stringify(secondTripCarpool.body));
  const completedDispatchSecondTripCarpool = await request(app).post(`/api/executions/${secondTrip.body.id}/dispatches`).send({
    dispatchId: secondDispatchId,
    executionSlotNo: 2,
  });
  assert.equal(completedDispatchSecondTripCarpool.status, 201, JSON.stringify(completedDispatchSecondTripCarpool.body));
  secondTrip = { body: completedDispatchSecondTripCarpool.body };
  assert.deepEqual(secondTrip.body.legs[0].dispatches.map((item) => item.executionSlotNo), [2, 2, 1]);
  const dispatchStatusesAfterCreatingSecondTrip = await query(
    'SELECT id,dispatch_status FROM dispatches WHERE id=ANY($1::int[]) ORDER BY id',
    [[firstDispatchId, secondDispatchId]],
  );
  assert.deepEqual(dispatchStatusesAfterCreatingSecondTrip.rows.map((row) => row.dispatch_status), ['assigned', 'assigned']);
  const oneTripDispatchSlots = await query(
    `SELECT eld.slot_no
     FROM execution_leg_dispatches eld
     JOIN dispatch_legs dl ON dl.id=eld.dispatch_leg_id
    JOIN execution_legs el ON el.id=eld.execution_leg_id
    JOIN executions e ON e.id=el.execution_id
     WHERE dl.dispatch_id=$1 AND eld.active=TRUE AND e.status<>'cancelled'
     ORDER BY eld.slot_no`,
    [secondDispatchId],
  );
  assert.deepEqual(oneTripDispatchSlots.rows.map((row) => Number(row.slot_no)), [1, 2]);
  const secondCompleted = await completeTrip(secondTrip, [
    { dispatchId: firstDispatchId, transportFee: 125, fuelLiters: 4.5, mileageOwner: true },
    { dispatchId: secondDispatchId, transportFee: 20, fuelLiters: '', mileageOwner: false },
    { dispatchId: thirdDispatchId, transportFee: 0, fuelLiters: '', mileageOwner: false },
  ], 70100, 70110, '14:00-15:00');
  assert.equal(secondCompleted.status, 200, JSON.stringify(secondCompleted.body));
  const statusesAfterBothTrips = await query(
    'SELECT id,dispatch_status FROM dispatches WHERE id=ANY($1::int[]) ORDER BY id',
    [[firstDispatchId, secondDispatchId]],
  );
  assert.deepEqual(statusesAfterBothTrips.rows.map((row) => row.dispatch_status), ['completed', 'completed']);

  const firstTripDetails = await request(app).get('/api/executions');
  const firstRecord = firstTripDetails.body.find((item) => Number(item.id) === Number(firstTrip.body.id));
  const secondRecord = firstTripDetails.body.find((item) => Number(item.id) === Number(secondTrip.body.id));
  const firstDispatchRow = firstRecord.legs[0].dispatches.find((item) => Number(item.id) === firstDispatchId);
  const secondDispatchRow = firstRecord.legs[0].dispatches.find((item) => Number(item.id) === secondDispatchId);
  const secondTripDispatchRow = secondRecord.legs[0].dispatches.find((item) => Number(item.id) === firstDispatchId);
  const secondTripCompletedDispatchRow = secondRecord.legs[0].dispatches.find((item) => Number(item.id) === secondDispatchId);
  const secondTripCarpoolDispatchRow = secondRecord.legs[0].dispatches.find((item) => Number(item.id) === thirdDispatchId);
  assert.equal(Number(firstDispatchRow.transportFee), 50);
  assert.equal(Number(secondDispatchRow.transportFee), 0);
  assert.equal(firstDispatchRow.mileage, null);
  assert.equal(secondDispatchRow.mileage, 7);
  assert.equal(secondTripDispatchRow.mileage, 10);
  assert.equal(Number(secondTripDispatchRow.transportFee), 125);
  assert.equal(secondTripCompletedDispatchRow.executionSlotNo, 2);
  assert.equal(Number(secondTripCompletedDispatchRow.transportFee), 20);
  assert.equal(secondTripCarpoolDispatchRow.executionSlotNo, 1);
  assert.equal(Number(secondTripCarpoolDispatchRow.transportFee), 0);
  assert.equal(Number(secondTripDispatchRow.fuelLiters), 4.5);

  const shareLegIds = [Number(firstTrip.body.legs[0].id), Number(secondTrip.body.legs[0].id)].sort((first, second) => first - second);
  await query(
    `INSERT INTO execution_leg_shares (execution_leg_id,shared_execution_leg_id,relation_type,mileage_representative_leg_id)
     VALUES ($1,$2,'pickup',$3)`,
    [shareLegIds[0],shareLegIds[1],Number(firstTrip.body.legs[0].id)],
  );
  const firstTripOvertime = await request(app).post('/api/driver-overtime').send({
    driverPersonId: driverId,
    overtimeType: '平日加班',
    workDate: '2026-12-23',
    startTime: '12:00',
    endTime: '12:48',
    hours: 0.8,
    reason: '共乘返程加班',
    executionId: firstTrip.body.id,
    dispatchId: firstDispatchId,
  });
  assert.equal(firstTripOvertime.status, 201, JSON.stringify(firstTripOvertime.body));
  const firstTripWithOvertime = await request(app).get('/api/executions');
  const firstOvertimeLeg = firstTripWithOvertime.body.find((item) => Number(item.id) === Number(firstTrip.body.id)).legs[0];
  assert.equal(Number(firstOvertimeLeg.overtimeHours), 0.8);
  assert.equal(firstOvertimeLeg.overtimeTime, '12:00–12:48');
  assert.equal(Number(firstOvertimeLeg.overtimeRecord.dispatchId), firstDispatchId);
  assert.equal(firstOvertimeLeg.overtimeRecord.status, 'pending');
  const dispatchesWithOvertime = await request(app).get('/api/dispatches');
  const firstDispatchOvertime = dispatchesWithOvertime.body.find((item) => Number(item.id) === firstDispatchId);
  const secondDispatchOvertime = dispatchesWithOvertime.body.find((item) => Number(item.id) === secondDispatchId);
  assert.equal(firstDispatchOvertime.overtimeRecords.length, 1);
  assert.equal(Number(firstDispatchOvertime.overtimeRecords[0].hours), 0.8);
  assert.equal(firstDispatchOvertime.overtimeRecords[0].executionNo, firstTrip.body.executionNo);
  assert.equal(secondDispatchOvertime.overtimeRecords.length, 0);
  const duplicateSharedOvertime = await request(app).post('/api/driver-overtime').send({
    driverPersonId: driverId,
    overtimeType: '平日加班',
    workDate: '2026-12-23',
    startTime: '12:00',
    endTime: '12:48',
    hours: 0.8,
    reason: '不應重複計算',
    executionId: secondTrip.body.id,
    dispatchId: thirdDispatchId,
  });
  assert.equal(duplicateSharedOvertime.status, 409);

  const executionEntryDispatchId = await createDispatch('執行單加班同步測試', '2026-12-24T08:30:00', false);
  const executionEntryTrip = await request(app).post('/api/executions').send({
    tripDispatchIds: [executionEntryDispatchId],
    vehicleId,
    driverPersonId: driverId,
  });
  assert.equal(executionEntryTrip.status, 201, JSON.stringify(executionEntryTrip.body));
  const executionEntry = await request(app).put(`/api/executions/${executionEntryTrip.body.id}/paper-record`).send({
    action: 'complete',
    legs: [{
      id: executionEntryTrip.body.legs[0].id,
      vehicleId,
      driverPersonId: driverId,
      actualTime: '08:30-09:00',
      startMileage: 70200,
      endMileage: 70205,
      overtimeHours: 0.8,
      overtimeTime: '09:00–09:48',
      overtimeType: '平日加班',
      overtimeReason: '執行單登錄加班',
      overtimeDispatchId: executionEntryDispatchId,
      dispatchRecords: [{ dispatchId: executionEntryDispatchId, transportFee: 0, fuelLiters: '', mileageOwner: true }],
    }],
  });
  assert.equal(executionEntry.status, 200, JSON.stringify(executionEntry.body));
  const executionOvertimeId = Number(executionEntry.body.legs[0].overtimeRecord.id);
  assert.equal(executionEntry.body.legs[0].overtimeRecord.status, 'pending');
  const overtimeListAfterExecutionEntry = await request(app).get('/api/driver-overtime');
  const mirroredOvertime = overtimeListAfterExecutionEntry.body.find((row) => Number(row.id) === executionOvertimeId);
  assert.equal(mirroredOvertime.execution_no, executionEntryTrip.body.executionNo);
  assert.ok(mirroredOvertime.dispatch_no);
  assert.equal(mirroredOvertime.work_date, '2026-12-24');
  const overtimeFormUpdate = await request(app).post('/api/driver-overtime').send({
    driverPersonId: driverId,
    overtimeType: '平日加班',
    workDate: '2026-12-24',
    startTime: '09:00',
    endTime: '09:48',
    hours: 0.8,
    reason: '執行單登錄加班',
    executionId: executionEntryTrip.body.id,
    dispatchId: executionEntryDispatchId,
  });
  assert.equal(overtimeFormUpdate.status, 201, JSON.stringify(overtimeFormUpdate.body));
  assert.equal(Number(overtimeFormUpdate.body.id), executionOvertimeId);
  const executionOvertimeCount = await query('SELECT COUNT(*)::int AS total FROM driver_overtime_records WHERE execution_id=$1', [executionEntryTrip.body.id]);
  assert.equal(executionOvertimeCount.rows[0].total, 1);
  const approvedExecutionOvertime = await request(app).patch(`/api/driver-overtime/${executionOvertimeId}/review`).send({ status: 'approved' });
  assert.equal(approvedExecutionOvertime.status, 200, JSON.stringify(approvedExecutionOvertime.body));
  const attendanceAfterApproval = await request(app).get('/api/driver-attendance?year=2026');
  assert.equal(attendanceAfterApproval.status, 200, JSON.stringify(attendanceAfterApproval.body));
  assert.equal(Number(attendanceAfterApproval.body.find((row) => Number(row.driver_person_id) === driverId).overtime_hours), 0.8);

  const savedFees = await query(
    `SELECT d.id,SUM(eld.transport_fee) AS total_fee
     FROM dispatches d JOIN dispatch_legs dl ON dl.dispatch_id=d.id AND dl.leg_type='outbound'
     JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE
     WHERE d.id=ANY($1::int[]) GROUP BY d.id ORDER BY d.id`,
    [[firstDispatchId,secondDispatchId]],
  );
  assert.deepEqual(savedFees.rows.map((row) => [Number(row.id), Number(row.total_fee)]), [
    [firstDispatchId, 175],
    [secondDispatchId, 20],
  ]);

  const updatedSecondTripFee = await request(app).put(`/api/executions/${secondTrip.body.id}/paper-record`).send({
    action: 'draft',
    legs: [{
      id: secondTrip.body.legs[0].id,
      vehicleId,
      driverPersonId: driverId,
      actualTime: '14:00-15:00',
      startMileage: 70100,
      endMileage: 70110,
      dispatchRecords: [
        {
          dispatchId: firstDispatchId,
          transportFee: 135,
          fuelLiters: 4.5,
          mileageOwner: true,
        },
        {
          dispatchId: secondDispatchId,
          transportFee: 20,
          fuelLiters: '',
          mileageOwner: false,
        },
        { dispatchId: thirdDispatchId, transportFee: 0, fuelLiters: '', mileageOwner: false },
      ],
    }],
  });
  assert.equal(updatedSecondTripFee.status, 200, JSON.stringify(updatedSecondTripFee.body));
  const updatedExecutions = await request(app).get('/api/executions');
  const updatedFirstTrip = updatedExecutions.body.find((item) => Number(item.id) === Number(firstTrip.body.id));
  const updatedSecondTrip = updatedExecutions.body.find((item) => Number(item.id) === Number(secondTrip.body.id));
  assert.equal(Number(updatedFirstTrip.legs[0].dispatches.find((item) => Number(item.id) === firstDispatchId).transportFee), 50);
  assert.equal(Number(updatedSecondTrip.legs[0].dispatches.find((item) => Number(item.id) === firstDispatchId).transportFee), 135);
  assert.equal(Number(updatedSecondTrip.legs[0].dispatches.find((item) => Number(item.id) === secondDispatchId).transportFee), 20);
  assert.equal(Number(updatedSecondTrip.legs[0].dispatches.find((item) => Number(item.id) === thirdDispatchId).transportFee), 0);
  assert.equal(updatedFirstTrip.legs[0].sharedExecutions[0].relationType, 'pickup');
  assert.equal(Number(updatedFirstTrip.legs[0].sharedExecutions[0].mileageRepresentativeLegId), Number(firstTrip.body.legs[0].id));
  const finalPaperFees = await query(
    `SELECT d.id,SUM(eld.transport_fee) AS total_fee
     FROM dispatches d
     JOIN dispatch_legs dl ON dl.dispatch_id=d.id AND dl.leg_type='outbound'
     JOIN execution_leg_dispatches eld ON eld.dispatch_leg_id=dl.id AND eld.active=TRUE
     WHERE d.id=ANY($1::int[]) GROUP BY d.id ORDER BY d.id`,
    [[firstDispatchId,secondDispatchId]],
  );
  assert.deepEqual(finalPaperFees.rows.map((row) => [Number(row.id), Number(row.total_fee)]), [
    [firstDispatchId, 185],
    [secondDispatchId, 20],
  ]);

  const paperDispatchIds = [
    await createDispatch('紙本共乘甲', '2026-12-24T08:00:00'),
    await createDispatch('紙本共乘乙', '2026-12-24T08:15:00'),
  ];
  await query('UPDATE dispatches SET transport_fee_base=200 WHERE id=ANY($1::int[])', [paperDispatchIds]);
  const paperTripPrimary = await request(app).post('/api/executions').send({
    tripDispatchIds: [paperDispatchIds[0]],
    vehicleId,
    driverPersonId: driverId,
  });
  assert.equal(paperTripPrimary.status, 201, JSON.stringify(paperTripPrimary.body));
  const paperTripCarpool = await request(app).post(`/api/executions/${paperTripPrimary.body.id}/dispatches`).send({
    dispatchId: paperDispatchIds[1],
  });
  assert.equal(paperTripCarpool.status, 201, JSON.stringify(paperTripCarpool.body));
  const paperTrip = { body: paperTripCarpool.body };
  const createdPaperTrip = await request(app).get('/api/executions');
  const createdPaperLeg = createdPaperTrip.body.find((item) => Number(item.id) === Number(paperTrip.body.id)).legs[0];
  assert.ok(createdPaperLeg.dispatches.every((item) => item.transportFeeManual === false));
  assert.ok(createdPaperLeg.dispatches.every((item) => item.transportFee == null));

  const paperRecords = paperDispatchIds.map((dispatchId) => ({
    dispatchId,
    transportFee: '100',
    fuelLiters: '',
  }));
  const savedPaperDraft = await request(app).put(`/api/executions/${paperTrip.body.id}/paper-record`).send({
    action: 'draft',
    legs: [{
      id: paperTrip.body.legs[0].id,
      vehicleId,
      driverPersonId: driverId,
      dispatchRecords: paperRecords,
    }],
  });
  assert.equal(savedPaperDraft.status, 200, JSON.stringify(savedPaperDraft.body));
  assert.deepEqual(savedPaperDraft.body.legs[0].dispatches.map((item) => [
    Number(item.transportFee),
    item.transportFeeManual,
    item.mileage,
  ]), [[100, true, null], [100, true, null]]);

  const savedAutoPaperDraft = await request(app).put(`/api/executions/${paperTrip.body.id}/paper-record`).send({
    action: 'draft',
    legs: [{
      id: paperTrip.body.legs[0].id,
      vehicleId,
      driverPersonId: driverId,
      dispatchRecords: paperRecords.map((record, index) => ({
        ...record,
        transportFeeManual: index !== 0,
      })),
    }],
  });
  assert.equal(savedAutoPaperDraft.status, 200, JSON.stringify(savedAutoPaperDraft.body));
  assert.deepEqual(savedAutoPaperDraft.body.legs[0].dispatches.map((item) => [
    Number(item.transportFee),
    item.transportFeeManual,
  ]), [[100, false], [100, true]]);

  const completedPaperTrip = await completeTrip(paperTrip, paperRecords, 70200, 70210, '08:00-09:00');
  assert.equal(completedPaperTrip.status, 200, JSON.stringify(completedPaperTrip.body));
  assert.deepEqual(completedPaperTrip.body.legs[0].dispatches.map((item) => [
    Number(item.transportFee),
    item.transportFeeManual,
    item.mileage,
  ]), [[100, true, 10], [100, true, null]]);

  const laterPaperTrip = await request(app).post('/api/executions').send({
    tripDispatchIds: [paperDispatchIds[0]],
    vehicleId,
    driverPersonId: driverId,
  });
  assert.equal(laterPaperTrip.status, 201, JSON.stringify(laterPaperTrip.body));
  const reloadedPaperTrips = await request(app).get('/api/executions');
  const preservedPaperTrip = reloadedPaperTrips.body.find((item) => Number(item.id) === Number(paperTrip.body.id));
  const laterPaperRecord = reloadedPaperTrips.body.find((item) => Number(item.id) === Number(laterPaperTrip.body.id));
  const preservedManualFee = preservedPaperTrip.legs[0].dispatches.find((item) => Number(item.id) === paperDispatchIds[0]);
  const laterUnenteredFee = laterPaperRecord.legs[0].dispatches[0];
  assert.equal(Number(preservedManualFee.transportFee), 100);
  assert.equal(preservedManualFee.transportFeeManual, true);
  assert.equal(laterUnenteredFee.transportFeeManual, false);
  assert.equal(laterUnenteredFee.transportFee, null);
});

test('creates and updates daily itineraries from the official workday calendar', async () => {
  const originalFetch = globalThis.fetch;
  const year = 2026;
  const csvRows = ['西元日期,星期,是否放假,備註'];
  for (let day = 1; day <= 365; day += 1) {
    const date = new Date(Date.UTC(year, 0, day)).toISOString().slice(0, 10).replace(/-/g, '');
    const isWorkday = date === '20261224';
    csvRows.push(`${date},一,${isWorkday ? '0' : '2'},`);
  }
  const csv = csvRows.join('\r\n');
  globalThis.fetch = async (url) => {
    if (String(url).includes('data.gov.tw')) {
      return {
        ok: true,
        json: async () => ({
          result: {
            distribution: [{
              resourceDescription: '115年政府行政機關辦公日曆表',
              resourceFormat: 'CSV',
              resourceDownloadUrl: 'https://www.dgpa.gov.tw/115.csv',
            }],
          },
        }),
      };
    }
    return { ok: true, text: async () => csv };
  };

  try {
    const month = await request(app).get('/api/daily-itineraries?year=2026&month=12');
    assert.equal(month.status, 200, JSON.stringify(month.body));
    assert.equal(month.body.calendar.length, 31);
    assert.equal(month.body.itineraries.length, 2);
    assert.ok(month.body.itineraries.every((item) => item.date === '2026-12-24'));

    const pickup = month.body.itineraries.find((item) => item.tripType === 'pickup');
    const saved = await request(app).put(`/api/daily-itineraries/${pickup.id}`).send({
      actualStartTime: '08:05',
      actualEndTime: '08:55',
      startMileage: 100,
      endMileage: 112,
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.distance, 12);

    const openedHoliday = await request(app).patch('/api/daily-itinerary-calendar/2026-12-25').send({
      isWorkday: true,
      note: '補班',
    });
    assert.equal(openedHoliday.status, 200, JSON.stringify(openedHoliday.body));
    const updatedMonth = await request(app).get('/api/daily-itineraries?year=2026&month=12');
    assert.equal(updatedMonth.body.itineraries.length, 4);
    assert.equal(updatedMonth.body.itineraries.filter((item) => item.date === '2026-12-25').length, 2);

    const closedWorkday = await request(app).patch('/api/daily-itinerary-calendar/2026-12-24').send({
      isWorkday: false,
      note: '停班',
    });
    assert.equal(closedWorkday.status, 200, JSON.stringify(closedWorkday.body));
    const finalMonth = await request(app).get('/api/daily-itineraries?year=2026&month=12');
    assert.equal(finalMonth.body.itineraries.length, 2);
    assert.ok(finalMonth.body.itineraries.every((item) => item.date === '2026-12-25'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('returns driver leave dates as timezone-independent calendar dates', async () => {
  const unit = await request(app).post('/api/units').send({
    name: `請假日期時區測試-${Date.now()}`,
  });
  assert.equal(unit.status, 201, JSON.stringify(unit.body));
  const driver = await request(app).post('/api/persons').send({
    name: '請假日期時區測試駕駛',
    unitId: unit.body.id,
    status: 'active',
  });
  assert.equal(driver.status, 201, JSON.stringify(driver.body));
  await grantTestDriverRole(driver.body.id);

  const leave = await request(app).post('/api/driver-leaves').send({
    driverPersonId: driver.body.id,
    leaveType: '特休',
    leaveDate: '2026-02-25',
    leaveHours: 8,
    startTime: '08:00',
    endTime: '17:30',
  });
  assert.equal(leave.status, 201, JSON.stringify(leave.body));

  const leaves = await request(app).get('/api/driver-leaves');
  assert.equal(leaves.status, 200, JSON.stringify(leaves.body));
  const savedLeave = leaves.body.find((row) => Number(row.id) === Number(leave.body.id));
  assert.equal(savedLeave.start_date, '2026-02-25');
  assert.equal(savedLeave.end_date, '2026-02-25');
});
