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
    vehicleType: 'car',
    seats: 5,
    ownerUnitId: unitRes.body.id,
    status: 'available',
  });

  assert.equal(vehicleRes.status, 201);
  assert.equal(vehicleRes.body.plate_no, 'ABC-1234');

  const vehicleWithoutLegacyFields = await request(app).post('/api/vehicles').send({
    plateNo: 'XYZ-9876',
    vehicleType: 'van',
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


test('public booking stores applicant details on the request without a personnel record', async () => {
  const unitRes = await request(app).post('/api/units').send({ name: 'Public booking unit' });
  assert.equal(unitRes.status, 201);
  const response = await request(app).post('/api/public/requests').send({
    unitId: unitRes.body.id,
    requesterName: 'Public Applicant',
    purpose: 'Public booking acceptance',
    contactPhone: '0900000000',
    legs: [
      { legType: 'outbound', startTime: '2027-01-15T08:00:00', endTime: '2027-01-15T09:00:00', departureLocation: 'Office', destination: 'Station', passengerCount: 1 },
      { legType: 'return', startTime: '2027-01-15T16:00:00', endTime: '2027-01-15T17:00:00', departureLocation: 'Station', destination: 'Office', passengerCount: 1 },
    ],
  });
  assert.equal(response.status, 201);
  assert.equal(response.body.created_by_person_id, null);
  assert.equal(response.body.requester_name, 'Public Applicant');
});
