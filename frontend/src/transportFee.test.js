import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTransportFee } from './transportFee.js';

const fee = (options) => calculateTransportFee({
  vehicleType: '復康巴士',
  ...options,
});

test('calculates solo rehabilitation-bus fares as a full round trip without a second execution', () => {
  assert.equal(fee({ destination: '部彰' }), 400);
  assert.equal(fee({ destination: '彰基' }), 200);
});

test('splits rehabilitation-bus round-trip fares across two executions', () => {
  assert.equal(fee({ destination: '部彰', hasSecondExecution: true }), 200);
  assert.equal(fee({ destination: '彰基', hasSecondExecution: true }), 100);
});

test('uses the mixed-route carpool reductions and leaves unshared return trips undiscounted', () => {
  const carpoolDestinations = ['部彰', '彰基'];
  assert.equal(fee({ destination: '部彰', carpoolDestinations, hasSecondExecution: true }), 150);
  assert.equal(fee({ destination: '彰基', carpoolDestinations, hasSecondExecution: true }), 50);
  assert.equal(fee({ destination: '部彰', hasSecondExecution: true, executionSlotNo: 2 }), 200);
  assert.equal(fee({ destination: '彰基', hasSecondExecution: true, executionSlotNo: 2 }), 100);
});

test('reduces same-destination carpools by the configured city or department amount', () => {
  assert.equal(fee({ destination: '部彰', carpoolDestinations: ['部彰', '部彰'], hasSecondExecution: true }), 100);
  assert.equal(fee({ destination: '市區', carpoolDestinations: ['市區', '彰基'], hasSecondExecution: true }), 50);
});

test('applies ambulance discharge and outpatient fares without carpool discounts', () => {
  const ambulanceFee = (options) => calculateTransportFee({ vehicleType: '救護車', ...options });
  assert.equal(ambulanceFee({ requestCategories: ['discharge'], destination: '彰基' }), 900);
  assert.equal(ambulanceFee({ requestCategories: ['discharge'], destination: '部彰' }), 1500);
  assert.equal(ambulanceFee({ requestCategories: ['outpatient'], destination: '彰基' }), 1800);
  assert.equal(ambulanceFee({ requestCategories: ['outpatient'], destination: '部彰', hasSecondExecution: true }), 1500);
  assert.equal(ambulanceFee({ requestCategories: ['emergency_outbound'], destination: '彰基' }), 0);
});

test('does not charge official business or daycare requests', () => {
  assert.equal(fee({ destination: '部彰', requestCategories: ['official_business'] }), null);
  assert.equal(fee({ destination: '市區', requestCategories: ['daycare'] }), null);
});
