import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deduplicateSharedLegMileages,
  getReportExportColumns,
  getSharedLegMileageRepresentatives,
  getSharedLegMileageGroup,
} from './executionReport.js';

test('uses one representative for shared legs and a distinct representative for other vehicles and trips', () => {
  const executions = [
    { id: 1, status: 'completed', legs: [{ id: 11, sharedExecutions: [{ sharedExecutionLegId: 21 }] }, { id: 12, sharedExecutions: [] }] },
    { id: 2, status: 'completed', legs: [{ id: 21, sharedExecutions: [{ sharedExecutionLegId: 11 }] }] },
  ];
  const representatives = getSharedLegMileageRepresentatives(executions);

  assert.equal(getSharedLegMileageGroup(executions[0].legs[0], representatives), 11);
  assert.equal(getSharedLegMileageGroup(executions[1].legs[0], representatives), 11);
  assert.equal(getSharedLegMileageGroup(executions[0].legs[1], representatives), null);
});

test('chooses a completed leg as the representative when its linked record is still open', () => {
  const executions = [
    { id: 1, status: 'assigned', legs: [{ id: 10, sharedExecutions: [{ sharedExecutionLegId: 20 }] }] },
    { id: 2, status: 'completed', legs: [{ id: 20, sharedExecutions: [{ sharedExecutionLegId: 10 }] }] },
  ];

  const representatives = getSharedLegMileageRepresentatives(executions);
  assert.equal(representatives.get(20), 20);
  assert.equal(getSharedLegMileageGroup(executions[1].legs[0], representatives), 20);
});

test('shows shared mileage once per filtered report while keeping separate vehicle rows', () => {
  const rows = deduplicateSharedLegMileages([
    { legId: 11, sharedMileageGroup: 11, distance: 19 },
    { legId: 21, sharedMileageGroup: 11, distance: 19 },
    { legId: 31, sharedMileageGroup: null, distance: 10 },
    { legId: 32, sharedMileageGroup: null, distance: 9 },
  ]);

  assert.deepEqual(rows.map(({ mileage, mileageDeduplicated }) => [mileage, mileageDeduplicated]), [
    [19, false],
    [null, true],
    [10, false],
    [9, false],
  ]);
  assert.deepEqual(deduplicateSharedLegMileages(rows.slice(1, 2)).map((row) => row.mileage), [19]);
});

test('Excel columns rename the actual-location heading and omit change reasons', () => {
  const columns = getReportExportColumns([
    { key: 'route', header: '實際地點' },
    { key: 'destinationChangeReason', header: '地點異動原因' },
    { key: 'mileage', header: '里程數' },
  ]);

  assert.deepEqual(columns, [
    { key: 'route', header: '地點' },
    { key: 'mileage', header: '里程數' },
  ]);
});
