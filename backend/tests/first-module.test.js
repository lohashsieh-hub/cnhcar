import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestAdminSession, logoutTestAdminSession, requestWithAdminSession as request } from './helpers.js';
import { app } from '../src/server.js';
import { initDb, closePool, query } from '../src/db.js';

let server;

test.before(async () => {
  process.env.NODE_ENV = 'test';
  await initDb();
  await createTestAdminSession(app);
});

test.after(async () => {
  await logoutTestAdminSession(app);
  await query('DELETE FROM travel_requests');
  await query("DELETE FROM medical_institutions WHERE name IN ('Public booking test hospital','Public booking renamed hospital')");
  await query('DELETE FROM driver_leave_requests');
  await query('DELETE FROM driver_overtime_records');
  await query('DELETE FROM driver_leave_allowances');
  await query('DELETE FROM accounts');
  await query('DELETE FROM vehicles');
  await query('DELETE FROM persons');
  await query('DELETE FROM units');
  await closePool();
});

test('health endpoint works', async () => {
  const res = await request(app).get('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
});

test('can create unit, person, account and vehicle', async () => {
  const unitRes = await request(app).post('/api/units').send({
    name: 'General Services',
  });

  assert.equal(unitRes.status, 201);
  assert.equal(unitRes.body.name, 'General Services');

  const personRes = await request(app).post('/api/persons').send({
    name: '王小明',
    status: 'active',
  });

  assert.equal(personRes.status, 201);

  const roleRes = await request(app).get('/api/roles');
  const dispatcherRole = roleRes.body.find((role) => role.code === 'dispatcher');
  assert.ok(dispatcherRole);

  const accountRes = await request(app).post('/api/accounts').send({
    username: 'wang001',
    email: 'wang001@example.com',
    password: 'Test-password-123',
    roleIds: [dispatcherRole.id],
    personId: personRes.body.id,
    status: 'active',
  });

  assert.equal(accountRes.status, 201);
  assert.equal(accountRes.body.username, 'wang001');

  const vehicleRes = await request(app).post('/api/vehicles').send({
    plateNo: 'ABC-1234',
    vehicleNo: 'V-001',
    vehicleType: '\u96fb\u52d5\u8eca',
    seats: 5,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });

  assert.equal(vehicleRes.status, 201);
  assert.equal(vehicleRes.body.plate_no, 'ABC-1234');
  const legacyVehicle = await request(app).post('/api/vehicles').send({ plateNo: 'OLD-0001', vehicleType: 'car', seats: 5, status: 'available' });
  assert.equal(legacyVehicle.status, 400);

  const vehicleWithoutLegacyFields = await request(app).post('/api/vehicles').send({
    plateNo: 'XYZ-9876',
    vehicleType: '\u5fa9\u5eb7\u5df4\u58eb',
    seats: 8,
    status: 'available',
  });
  assert.equal(vehicleWithoutLegacyFields.status, 201);
  assert.equal(vehicleWithoutLegacyFields.body.owner_unit_id, null);
  assert.equal(vehicleWithoutLegacyFields.body.vehicle_no, null);

  const accountListRes = await request(app).get('/api/accounts');
  assert.equal(accountListRes.status, 200);
  assert.ok(accountListRes.body.some((item) => item.username === 'wang001'));

  const vehicleListRes = await request(app).get('/api/vehicles');
  assert.equal(vehicleListRes.status, 200);
  assert.ok(vehicleListRes.body.some((item) => item.plate_no === 'ABC-1234'));
});


test('daycare booking does not require or store a case number', async () => {
  const unitRes = await request(app).post('/api/units').send({ name: 'Daycare no case test unit' });
  assert.equal(unitRes.status, 201);
  const options = await request(app).get('/api/public/booking-options');
  const response = await request(app).post('/api/public/requests').send({
    unitId: unitRes.body.id, requesterName: 'Daycare Applicant', bookingType: 'dispatch', useDate: '2099-01-01',
    startTime: '2099-01-01T07:00:00', endTime: '2099-01-01T07:30:00', requestedVehicleType: options.body.vehicleTypes[0],
    tripType: 'single', requestCategory: 'daycare', passengerCount: 1,
  });
  assert.equal(response.status, 201);
  assert.equal(response.body.destination, '\u5e02\u5340');
  assert.equal(response.body.case_no, null);
});

test('public booking stores applicant details on the request without a personnel record', async () => {
  const unitRes = await request(app).post('/api/units').send({ name: 'Public booking unit' });
  assert.equal(unitRes.status, 201);
  const institution = await request(app).post('/api/medical-institutions').send({ name: 'Public booking test hospital' });
  assert.equal(institution.status, 201);
  const options = await request(app).get('/api/public/booking-options');
  assert.deepEqual(options.body.vehicleTypes, ['復康巴士', '救護車', '電動車', '8人座', '1+12人座中巴', '2+8人座中巴', '機車']);
  assert.ok(options.body.medicalInstitutions.some((item) => item.id === institution.body.id));
  const response = await request(app).post('/api/public/requests').send({
    unitId: unitRes.body.id,
    requesterName: 'Public Applicant',
    bookingType: 'self_drive',
    selfDriveDriverName: 'Public Driver',
    hasInfectiousDisease: true,
    useDate: '2027-01-15',
    startTime: '2027-01-15T08:00:00',
    endTime: '2027-01-15T12:00:00',
    requestedVehicleType: '復康巴士',
    tripType: 'round_trip',
    requestCategory: 'outpatient',
    caseNo: 'PB-001',
    residentName: 'Test Resident',
    medicalInstitutionId: institution.body.id,
    paymentType: 'public',
    passengerCount: 2,
  });
  assert.equal(response.status, 201);
  assert.equal(response.body.created_by_person_id, null);
  assert.equal(response.body.requester_name, 'Public Applicant');
  const lookupRes = await request(app).get(`/api/public/requests/lookup?requestNo=${encodeURIComponent(response.body.request_no)}`);
  assert.equal(lookupRes.status, 200);
  const lookup = lookupRes.body[0];
  assert.equal(lookup.requestNo, response.body.request_no);
  assert.equal(lookup.requesterName, 'Public Applicant');
  assert.equal(lookup.unitName, 'Public booking unit');
  assert.match(String(lookup.startTime), /^2027-01-15/);
  assert.match(String(lookup.endTime), /^2027-01-15/);
  assert.equal(lookup.status, 'submitted');
  assert.equal(lookup.correctionReason, null);
  assert.equal(lookup.requestCategory, 'outpatient');
  assert.equal(lookup.purpose, '門診');
  assert.equal(lookup.destination, 'Public booking test hospital');
  assert.equal(lookup.residentName, 'Test Resident');
  assert.equal(lookup.businessReason, null);
  assert.equal(lookup.paymentType, 'public');
  assert.deepEqual(Object.keys(lookup).sort(), [
    'businessReason', 'correctionReason', 'destination', 'endTime', 'paymentType',
    'purpose', 'requestCategory', 'requestNo', 'requesterName', 'residentName',
    'startTime', 'status', 'unitName',
  ].sort());
  const useDateLookup = await request(app).get(`/api/public/requests/lookup?useDate=2027-01-15&unitId=${unitRes.body.id}`);
  assert.equal(useDateLookup.status, 200);
  assert.deepEqual(useDateLookup.body.map((item) => item.requestNo), [response.body.request_no]);
  const invalidUseDateLookup = await request(app).get('/api/public/requests/lookup?useDate=2027-02-30');
  assert.equal(invalidUseDateLookup.status, 400);
  assert.equal(response.body.request_no.startsWith('TR-'), true);
  const orders = await request(app).get('/api/requests');
  assert.ok(orders.body.some((order) => order.requestNo === response.body.request_no), 'BOOK submission is available in the dispatch order list');
  assert.equal(response.body.self_drive_driver_name, 'Public Driver');
  assert.equal(response.body.trip_type, 'round_trip');
  assert.equal(response.body.request_category, 'outpatient');
  assert.equal(response.body.medical_institution_id, institution.body.id);
  assert.equal(response.body.destination, 'Public booking test hospital');
  assert.equal(response.body.has_infectious_disease, true);
  assert.equal(response.body.legs.length, 1);
  assert.equal((await query('SELECT COUNT(*)::int AS count FROM dispatches WHERE request_id=$1', [response.body.id])).rows[0].count, 0);
  const renamedInstitution = await request(app).patch(`/api/medical-institutions/${institution.body.id}`).send({ name: 'Public booking renamed hospital' });
  assert.equal(renamedInstitution.status, 200);
  const savedOrder = await request(app).get(`/api/requests/${response.body.id}`);
  assert.equal(savedOrder.body.medicalInstitutionName, 'Public booking test hospital');
  const disabledInstitution = await request(app).patch(`/api/medical-institutions/${institution.body.id}`).send({ status: 'disabled' });
  assert.equal(disabledInstitution.status, 200);
  const optionsWithoutDisabled = await request(app).get('/api/public/booking-options');
  assert.equal(optionsWithoutDisabled.body.medicalInstitutions.some((item) => item.id === institution.body.id), false);
  const vehicle = await request(app).post('/api/vehicles').send({ plateNo: 'BOOK-SELF-001', vehicleType: '復康巴士', seats: 8 });
  assert.equal(vehicle.status, 201);
  const assignment = await request(app).post(`/api/requests/${response.body.id}/dispatch`).send({
    vehicleId: vehicle.body.id, scheduledStartTime: '2027-01-15T08:00:00', scheduledEndTime: '2027-01-15T12:00:00',
  });
  assert.equal(assignment.status, 201);
  assert.equal(assignment.body.driverPersonId, null);
  assert.equal(assignment.body.driverName, 'Public Driver');

  const daycare = await request(app).post('/api/public/requests').send({
    unitId: unitRes.body.id, requesterName: 'Daycare Applicant', bookingType: 'dispatch', useDate: '2027-01-16',
    startTime: '2027-01-16T08:00:00', endTime: '2027-01-16T12:00:00', requestedVehicleType: '8人座',
    tripType: 'single', requestCategory: 'daycare', hasInfectiousDisease: true, passengerCount: 1,
  });
  assert.equal(daycare.status, 201);
  assert.equal(daycare.body.destination, '市區');
  assert.equal(daycare.body.has_infectious_disease, false);
  assert.equal(daycare.body.case_no, null);
  const returnForCorrection = await request(app).patch(`/api/requests/${daycare.body.id}/status`).send({
    status: 'pending_correction', correctionReason: '請補充用車事由。',
  });
  assert.equal(returnForCorrection.status, 200);
  const correctionLookup = await request(app).get(`/api/public/requests/lookup?requestNo=${encodeURIComponent(daycare.body.request_no)}`);
  assert.equal(correctionLookup.status, 200);
  assert.equal(correctionLookup.body[0].status, 'pending_correction');
  assert.equal(correctionLookup.body[0].correctionReason, '請補充用車事由。');
});
