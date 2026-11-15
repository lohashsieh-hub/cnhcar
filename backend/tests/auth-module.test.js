import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { app } from '../src/server.js';
import { initDb, closePool, query } from '../src/db.js';

const testUnitCode = 'AUTHZ-TEST';
const otherUnitCode = 'AUTHZ-OTHER';
const applicantUsername = 'authz-applicant';
const clerkUsername = 'authz-clerk';
const driverUsername = 'authz-driver';
const disabledUsername = 'authz-disabled';
const adminUsername = 'authz-admin';
const createdUsername = 'authz-created';
const managementUnitCode = 'AUTHZ-MGMT';
const managementPersonEmail = 'authz-management@example.test';
const managementVehiclePlate = 'AUTHZ-MGMT-001';
const testPassword = 'authz-test-password';
let applicantPersonId;
let otherPersonId;
let unitId;
let otherUnitId;

test.before(async () => {
  process.env.NODE_ENV = 'test';
  await initDb();
  await query('DELETE FROM travel_requests WHERE purpose = $1', ['AUTHZ management request']);
  await query('DELETE FROM accounts WHERE username = $1', ['authz-management-account']);
  await query('DELETE FROM persons WHERE email = $1', [managementPersonEmail]);
  await query('DELETE FROM vehicles WHERE plate_no = $1', [managementVehiclePlate]);
  await query('DELETE FROM units WHERE code = $1', ['AUTHZ-MGMT-CHILD']);
  await query('DELETE FROM units WHERE code = $1', [managementUnitCode]);
  await query("DELETE FROM audit_logs WHERE actor = 'authz-admin' AND notes = '基礎資料異動' AND (details LIKE '%AUTHZ-MGMT%' OR details LIKE '%authz-management%' OR details LIKE '%管理測試%')");
  await query('DELETE FROM travel_requests WHERE purpose = $1', ['AUTHZ test request']);
  await query('DELETE FROM accounts WHERE username = ANY($1)', [[applicantUsername, clerkUsername, driverUsername, disabledUsername, adminUsername, createdUsername]]);
  await query('DELETE FROM persons WHERE email IN ($1, $2)', ['authz-applicant@example.test', 'authz-other@example.test']);
  await query('DELETE FROM vehicles WHERE plate_no = $1', ['AUTHZ-VEHICLE']);
  await query('DELETE FROM units WHERE code = ANY($1)', [[testUnitCode, otherUnitCode]]);

  const unitResult = await query(
    `INSERT INTO units (code, name, unit_type)
     VALUES ($1, '授權測試單位', 'department') RETURNING id`,
    [testUnitCode],
  );
  unitId = unitResult.rows[0].id;
  const otherUnitResult = await query(
    `INSERT INTO units (code, name, unit_type)
     VALUES ($1, '其他測試單位', 'department') RETURNING id`,
    [otherUnitCode],
  );
  otherUnitId = otherUnitResult.rows[0].id;
  const applicantResult = await query(
    `INSERT INTO persons (name, unit_id, email, is_driver, status)
     VALUES ('授權測試申請人', $1, 'authz-applicant@example.test', TRUE, 'active') RETURNING id`,
    [unitId],
  );
  applicantPersonId = applicantResult.rows[0].id;
  const otherResult = await query(
    `INSERT INTO persons (name, unit_id, email, is_driver, status)
     VALUES ('授權測試他人', $1, 'authz-other@example.test', TRUE, 'active') RETURNING id`,
    [otherUnitId],
  );
  otherPersonId = otherResult.rows[0].id;

  const rolesResult = await query("SELECT id, code FROM roles WHERE code IN ('applicant', 'unit_clerk', 'driver', 'admin')");
  const roleIds = Object.fromEntries(rolesResult.rows.map((role) => [role.code, role.id]));
  const passwordHash = await bcrypt.hash(testPassword, 4);
  await query(
    `INSERT INTO accounts (username, email, password_hash, role_id, person_id, status)
     VALUES
       ($1, 'authz-applicant@example.test', $3, $4, $5, 'active'),
       ($2, 'authz-disabled@example.test', $3, $4, $5, 'disabled'),
       ($6, 'authz-admin@example.test', $3, $7, NULL, 'active')`,
    [applicantUsername, disabledUsername, passwordHash, roleIds.applicant, applicantPersonId, adminUsername, roleIds.admin],
  );
  await query(
    `INSERT INTO accounts (username, email, password_hash, role_id, person_id, status)
     VALUES ($1, 'authz-clerk@example.test', $2, $3, $4, 'active'),
            ($5, 'authz-driver@example.test', $2, $6, $4, 'active')`,
    [clerkUsername, passwordHash, roleIds.unit_clerk, applicantPersonId, driverUsername, roleIds.driver],
  );
});

test.after(async () => {
  await query("DELETE FROM audit_logs WHERE actor = 'authz-admin' AND notes = '基礎資料異動' AND (details LIKE '%AUTHZ-MGMT%' OR details LIKE '%authz-management%' OR details LIKE '%管理測試%')");
  await query('DELETE FROM travel_requests WHERE purpose = $1', ['AUTHZ management request']);
  await query('DELETE FROM accounts WHERE username = $1', ['authz-management-account']);
  await query('DELETE FROM persons WHERE email = $1', [managementPersonEmail]);
  await query('DELETE FROM vehicles WHERE plate_no = $1', ['AUTHZ-MGMT-002']);
  await query('DELETE FROM vehicles WHERE plate_no = $1', [managementVehiclePlate]);
  await query('DELETE FROM units WHERE code = $1', ['AUTHZ-MGMT-CHILD']);
  await query('DELETE FROM units WHERE code = $1', [managementUnitCode]);
  await query("DELETE FROM dispatches WHERE request_id IN (SELECT id FROM travel_requests WHERE purpose = 'AUTHZ test request')");
  await query('DELETE FROM travel_requests WHERE purpose = $1', ['AUTHZ test request']);
  await query('DELETE FROM accounts WHERE username = ANY($1)', [[applicantUsername, clerkUsername, driverUsername, disabledUsername, adminUsername, createdUsername]]);
  await query('DELETE FROM persons WHERE email IN ($1, $2)', ['authz-applicant@example.test', 'authz-other@example.test']);
  await query('DELETE FROM vehicles WHERE plate_no = $1', ['AUTHZ-VEHICLE']);
  await query('DELETE FROM units WHERE code = ANY($1)', [[testUnitCode, otherUnitCode]]);
  await closePool();
});

test('reject unauthenticated access to protected API routes', async () => {
  const response = await request(app).get('/api/requests');

  assert.equal(response.status, 401);
  assert.equal(response.body.message, 'authentication required');
  assert.equal((await request(app).get('/api/requests').set('Origin', 'https://untrusted.example')).status, 403);
});

test('authenticate local accounts, enforce role access, and keep password hashes private', async () => {
  const applicant = request.agent(app);
  const applicantLogin = await applicant.post('/api/auth/login').send({ username: applicantUsername, password: testPassword });
  assert.equal(applicantLogin.status, 200);
  assert.equal(applicantLogin.body.user.roleCode, 'applicant');
  assert.equal(JSON.stringify(applicantLogin.body).includes('password_hash'), false);
  const sessionCookie = applicantLogin.headers['set-cookie']?.[0] || '';
  assert.match(sessionCookie, /HttpOnly/i);
  assert.match(sessionCookie, /SameSite=Lax/i);

  const badPassword = await request(app).post('/api/auth/login').send({ username: applicantUsername, password: 'wrong-password' });
  assert.equal(badPassword.status, 401);
  assert.equal(badPassword.body.message, '帳號或密碼錯誤，或帳號目前無法使用。');

  const currentUser = await applicant.get('/api/auth/me');
  assert.equal(currentUser.status, 200);
  assert.equal(currentUser.body.user.personId, applicantPersonId);

  const accountAccess = await applicant.get('/api/accounts');
  assert.equal(accountAccess.status, 403);
  assert.equal((await applicant.get('/api/reports/dashboard')).status, 403);
  assert.equal((await applicant.post('/api/requests/1/dispatch').send({})).status, 403);

  const spoofedRequest = await applicant.post('/api/requests').send({
    createdByPersonId: otherPersonId,
    actualDriverPersonId: otherPersonId,
    unitId,
    bookingType: 'dispatch',
    purpose: 'AUTHZ test request',
    startTime: '2026-12-20T08:00:00',
    endTime: '2026-12-20T12:00:00',
    departureLocation: '測試起點',
    destination: '測試目的地',
    passengerCount: 1,
    contactPhone: '0900000000',
  });
  assert.equal(spoofedRequest.status, 201);
  assert.equal(spoofedRequest.body.createdByPersonId, applicantPersonId);
  assert.equal(spoofedRequest.body.actualDriverPersonId, null);

  const otherRequest = await query(
    `INSERT INTO travel_requests (
       request_no, created_by_person_id, unit_id, booking_type, purpose,
       start_time, end_time, departure_location, destination, passenger_count, contact_phone
     ) VALUES ('TR-AUTHZ-OTHER', $1, $2, 'dispatch', 'AUTHZ test request',
       '2026-12-21T08:00:00', '2026-12-21T12:00:00', '測試起點', '測試目的地', 1, '0900000000')
     RETURNING id`,
    [otherPersonId, otherUnitId],
  );
  const ownRequests = await applicant.get('/api/requests');
  assert.equal(ownRequests.status, 200);
  assert.deepEqual(ownRequests.body.map((item) => item.id), [spoofedRequest.body.id]);
  assert.equal((await applicant.get(`/api/requests/${otherRequest.rows[0].id}`)).status, 404);

  const vehicle = await query(
    `INSERT INTO vehicles (plate_no, vehicle_type, seats, owner_unit_id)
     VALUES ('AUTHZ-VEHICLE', 'car', 5, $1) RETURNING id`,
    [unitId],
  );
  const ownDispatch = await query(
    `INSERT INTO dispatches (request_id, vehicle_id, driver_person_id, scheduled_start_time, scheduled_end_time)
     VALUES ($1, $2, $3, '2026-12-20T08:00:00', '2026-12-20T12:00:00') RETURNING id`,
    [spoofedRequest.body.id, vehicle.rows[0].id, applicantPersonId],
  );
  const otherDispatch = await query(
    `INSERT INTO dispatches (request_id, vehicle_id, driver_person_id, scheduled_start_time, scheduled_end_time)
     VALUES ($1, $2, $3, '2026-12-21T08:00:00', '2026-12-21T12:00:00') RETURNING id`,
    [otherRequest.rows[0].id, vehicle.rows[0].id, otherPersonId],
  );

  const clerk = request.agent(app);
  assert.equal((await clerk.post('/api/auth/login').send({ username: clerkUsername, password: testPassword })).status, 200);
  const unitRequests = await clerk.get('/api/requests');
  assert.deepEqual(unitRequests.body.map((item) => item.id), [spoofedRequest.body.id]);
  assert.equal((await clerk.get('/api/persons')).body.length, 1);
  const outOfUnitRequest = await clerk.post('/api/requests').send({
    createdByPersonId: otherPersonId,
    unitId: otherUnitId,
    bookingType: 'dispatch',
    purpose: 'AUTHZ outside unit',
    startTime: '2026-12-22T08:00:00',
    endTime: '2026-12-22T12:00:00',
    departureLocation: '測試起點',
    destination: '測試目的地',
    passengerCount: 1,
    contactPhone: '0900000000',
  });
  assert.equal(outOfUnitRequest.status, 403);

  const driver = request.agent(app);
  assert.equal((await driver.post('/api/auth/login').send({ username: driverUsername, password: testPassword })).status, 200);
  const driverDispatches = await driver.get('/api/dispatches');
  assert.deepEqual(driverDispatches.body.map((item) => item.id), [ownDispatch.rows[0].id]);
  assert.equal((await driver.post(`/api/dispatches/${otherDispatch.rows[0].id}/execute`).send({ tripStatus: 'in_progress' })).status, 403);

  const disabledLogin = await request(app).post('/api/auth/login').send({ username: disabledUsername, password: testPassword });
  assert.equal(disabledLogin.status, 401);
  assert.equal(disabledLogin.body.message, '帳號或密碼錯誤，或帳號目前無法使用。');

  const admin = request.agent(app);
  const adminLogin = await admin.post('/api/auth/login').send({ username: adminUsername, password: testPassword });
  assert.equal(adminLogin.status, 200);
  const accountList = await admin.get('/api/accounts');
  assert.equal(accountList.status, 200);
  assert.ok(accountList.body.every((account) => !Object.hasOwn(account, 'password_hash')));

  const createdAccount = await admin.post('/api/accounts').send({
    username: createdUsername,
    email: 'authz-created@example.test',
    password: 'New-user-password-123',
    roleId: (await query("SELECT id FROM roles WHERE code = 'applicant'")).rows[0].id,
    personId: applicantPersonId,
  });
  assert.equal(createdAccount.status, 201);
  assert.equal(Object.hasOwn(createdAccount.body, 'password_hash'), false);
  const createdAccountHash = await query('SELECT password_hash FROM accounts WHERE username = $1', [createdUsername]);
  assert.equal(await bcrypt.compare('New-user-password-123', createdAccountHash.rows[0].password_hash), true);

  const createdUser = request.agent(app);
  assert.equal((await createdUser.post('/api/auth/login').send({ username: createdUsername, password: 'New-user-password-123' })).status, 200);

  assert.equal((await applicant.post('/api/auth/logout')).status, 204);
  assert.equal((await applicant.get('/api/auth/me')).status, 401);
  assert.equal((await clerk.post('/api/auth/logout')).status, 204);
  assert.equal((await driver.post('/api/auth/logout')).status, 204);
  assert.equal((await createdUser.post('/api/auth/logout')).status, 204);
  assert.equal((await admin.post('/api/auth/logout')).status, 204);
});

test('admin can edit unit data but cannot deactivate a unit with active resources', async () => {
  const unitResult = await query(
    `INSERT INTO units (code, name, unit_type)
     VALUES ($1, '編輯前單位', 'department') RETURNING id`,
    [managementUnitCode],
  );
  const personResult = await query(
    `INSERT INTO persons (name, unit_id, email, is_driver, status)
     VALUES ('管理測試人員', $1, $2, TRUE, 'active') RETURNING id`,
    [unitResult.rows[0].id, managementPersonEmail],
  );
  await query(
    `INSERT INTO vehicles (plate_no, vehicle_type, seats, owner_unit_id, status)
     VALUES ($1, 'car', 5, $2, 'available')`,
    [managementVehiclePlate, unitResult.rows[0].id],
  );
  const applicantRole = await query("SELECT id FROM roles WHERE code = 'applicant'");
  const passwordHash = await bcrypt.hash(testPassword, 4);
  await query(
    `INSERT INTO accounts (username, email, password_hash, role_id, person_id, status)
     VALUES ('authz-management-account', 'authz-management-account@example.test', $1, $2, $3, 'active')`,
    [passwordHash, applicantRole.rows[0].id, personResult.rows[0].id],
  );
  const vehicleResult = await query('SELECT id FROM vehicles WHERE plate_no = $1', [managementVehiclePlate]);
  const requestResult = await query(
    `INSERT INTO travel_requests (
       request_no, created_by_person_id, actual_driver_person_id, unit_id, booking_type, purpose,
       start_time, end_time, departure_location, destination, passenger_count, contact_phone
     ) VALUES ('TR-AUTHZ-MGMT', $1, $1, $2, 'dispatch', 'AUTHZ management request',
       '2026-12-23T08:00:00', '2026-12-23T12:00:00', '管理測試起點', '管理測試目的地', 2, '0900000000')
     RETURNING id`,
    [personResult.rows[0].id, unitResult.rows[0].id],
  );
  const dispatchResult = await query(
    `INSERT INTO dispatches (request_id, vehicle_id, driver_person_id, scheduled_start_time, scheduled_end_time)
     VALUES ($1, $2, $3, '2026-12-23T08:00:00', '2026-12-23T12:00:00') RETURNING id`,
    [requestResult.rows[0].id, vehicleResult.rows[0].id, personResult.rows[0].id],
  );

  const admin = request.agent(app);
  assert.equal((await admin.post('/api/auth/login').send({ username: adminUsername, password: testPassword })).status, 200);

  const updateResponse = await admin.patch(`/api/units/${unitResult.rows[0].id}`).send({ name: '編輯後單位' });
  assert.equal(updateResponse.status, 200);
  assert.equal(updateResponse.body.name, '編輯後單位');

  const deactivateResponse = await admin.patch(`/api/units/${unitResult.rows[0].id}`).send({ status: 'disabled' });
  assert.equal(deactivateResponse.status, 409);
  assert.match(deactivateResponse.body.message, /人員|車輛|資源/);
  const childUnit = await query(
    `INSERT INTO units (code, name, unit_type, parent_unit_id)
     VALUES ('AUTHZ-MGMT-CHILD', '管理測試子單位', 'division', $1) RETURNING id`,
    [unitResult.rows[0].id],
  );
  assert.equal((await admin.patch(`/api/units/${unitResult.rows[0].id}`).send({ parentUnitId: childUnit.rows[0].id })).status, 409);

  const personUpdate = await admin.patch(`/api/persons/${personResult.rows[0].id}`).send({ name: '管理測試人員（已更名）' });
  assert.equal(personUpdate.status, 200);
  assert.equal(personUpdate.body.name, '管理測試人員（已更名）');
  const personDisableConflict = await admin.patch(`/api/persons/${personResult.rows[0].id}`).send({ status: 'disabled' });
  assert.equal(personDisableConflict.status, 409);

  const vehicleUpdate = await admin.patch(`/api/vehicles/${vehicleResult.rows[0].id}`).send({ plateNo: 'AUTHZ-MGMT-002' });
  assert.equal(vehicleUpdate.status, 200);
  assert.equal(vehicleUpdate.body.plate_no, 'AUTHZ-MGMT-002');
  assert.equal((await admin.patch(`/api/vehicles/${vehicleResult.rows[0].id}`).send({ seats: 1 })).status, 409);
  const vehicleDisableConflict = await admin.patch(`/api/vehicles/${vehicleResult.rows[0].id}`).send({ status: 'disabled' });
  assert.equal(vehicleDisableConflict.status, 409);

  const accountId = (await query('SELECT id FROM accounts WHERE username = $1', ['authz-management-account'])).rows[0].id;
  const adminAccountId = (await query('SELECT id FROM accounts WHERE username = $1', [adminUsername])).rows[0].id;
  const lastAdminDisable = await admin.patch(`/api/accounts/${adminAccountId}`).send({ status: 'disabled' });
  assert.equal(lastAdminDisable.status, 409);
  const lastAdminDemotion = await admin.patch(`/api/accounts/${adminAccountId}`).send({
    roleId: applicantRole.rows[0].id,
    personId: personResult.rows[0].id,
  });
  assert.equal(lastAdminDemotion.status, 409);
  const accountUpdate = await admin.patch(`/api/accounts/${accountId}`).send({ email: 'authz-management-updated@example.test' });
  assert.equal(accountUpdate.status, 200);
  assert.equal(accountUpdate.body.email, 'authz-management-updated@example.test');
  assert.equal(Object.hasOwn(accountUpdate.body, 'password_hash'), false);
  const accountDisable = await admin.patch(`/api/accounts/${accountId}`).send({ status: 'disabled' });
  assert.equal(accountDisable.status, 200);
  const disabledAccountLogin = await request(app).post('/api/auth/login').send({ username: 'authz-management-account', password: testPassword });
  assert.equal(disabledAccountLogin.status, 401);

  assert.equal((await admin.post(`/api/dispatches/${dispatchResult.rows[0].id}/cancel`).send({ reason: '完成管理測試' })).status, 200);
  assert.equal((await admin.patch(`/api/requests/${requestResult.rows[0].id}/status`).send({ status: 'cancelled' })).status, 200);
  const personDisable = await admin.patch(`/api/persons/${personResult.rows[0].id}`).send({ status: 'disabled' });
  assert.equal(personDisable.status, 200);
  assert.equal((await query('SELECT status FROM accounts WHERE id = $1', [accountId])).rows[0].status, 'disabled');
  const vehicleDisable = await admin.patch(`/api/vehicles/${vehicleResult.rows[0].id}`).send({ status: 'disabled' });
  assert.equal(vehicleDisable.status, 200);
  assert.equal((await admin.patch(`/api/units/${childUnit.rows[0].id}`).send({ status: 'disabled' })).status, 200);
  const unitDisable = await admin.patch(`/api/units/${unitResult.rows[0].id}`).send({ status: 'disabled' });
  assert.equal(unitDisable.status, 200);
  const historicalRequest = await admin.get(`/api/requests/${requestResult.rows[0].id}`);
  assert.equal(historicalRequest.status, 200);
  assert.equal(historicalRequest.body.status, 'cancelled');

  const auditRows = await admin.get('/api/audit-logs');
  assert.ok(auditRows.body.filter((log) => ['unit', 'person', 'vehicle', 'account'].includes(log.entityType)).length >= 7);
  assert.ok(auditRows.body.filter((log) => log.details.includes('AUTHZ-MGMT')).every((log) => log.actor === adminUsername));

  assert.equal((await admin.patch(`/api/units/${unitResult.rows[0].id}`).send({ status: 'active' })).status, 200);
  assert.equal((await admin.patch(`/api/persons/${personResult.rows[0].id}`).send({ status: 'active' })).status, 200);
  assert.equal((await admin.patch(`/api/vehicles/${vehicleResult.rows[0].id}`).send({ status: 'available' })).status, 200);
  assert.equal((await admin.patch(`/api/accounts/${accountId}`).send({ status: 'active' })).status, 200);
  const reactivatedUser = request.agent(app);
  assert.equal((await reactivatedUser.post('/api/auth/login').send({ username: 'authz-management-account', password: testPassword })).status, 200);
  assert.equal((await reactivatedUser.post('/api/auth/logout')).status, 204);
  assert.equal((await admin.post('/api/auth/logout')).status, 204);
});