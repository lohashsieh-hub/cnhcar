import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDriverReportMileage,
  buildDriverReportRows,
  deduplicateSharedLegMileages,
  getDispatchLocationDetails,
  getReportExportColumns,
  getReportExportRows,
  getSharedLegMileageRepresentatives,
  getSharedLegMileageGroup,
  reportExportColumns,
} from './executionReport.js';

test('uses linked dispatch locations and only includes recorded correction reasons', () => {
  assert.deepEqual(getDispatchLocationDetails([
    { dispatchLegId: 1, requestNo: 'A115-0001', destination: '漢基', destinationChangeReason: '改至漢基' },
    { dispatchLegId: 2, requestNo: 'A115-0002', destination: '彰基', destinationChangeReason: '' },
    { dispatchLegId: 3, requestNo: 'A115-0003', destination: '' },
  ]), [
    { id: 1, destination: '漢基', destinationChangeReason: '改至漢基' },
    { id: 2, destination: '彰基', destinationChangeReason: '' },
  ]);
});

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

test('Excel columns omit duplicate locations and change reasons', () => {
  const columns = getReportExportColumns([
    { key: 'clinic', header: '醫療院所' },
    { key: 'route', header: '實際地點' },
    { key: 'destinationChangeReason', header: '地點異動原因' },
    { key: 'mileage', header: '里程數' },
  ]);

  assert.deepEqual(columns, [
    { key: 'clinic', header: '醫療院所' },
    { key: 'mileage', header: '里程數' },
  ]);
});

test('Excel uses the actual location in the medical institution field when changed', () => {
  const rows = [
    { clinic: '彰基', route: '漢基' },
    { clinic: '彰基', route: '' },
  ];

  assert.deepEqual(getReportExportRows(rows).map((row) => row.clinic), ['漢基', '彰基']);
  assert.deepEqual(rows.map((row) => row.clinic), ['彰基', '彰基']);
});

test('Excel exports use exactly the four approved register column lists', () => {
  const expectedHeaders = {
    execution: ['派車單號', '單位', '用車日期', '起訖時間', '類別', '住民', '醫療院所', '事由', '共乘1', '共乘2', '駕駛', '車號', '里程數', '交通費', '加油數', '加班時數'],
    traffic: ['派車單號', '單位', '用車日期', '起訖時間', '類別', '案號', '住民', '醫療院所', '共乘1', '共乘2', '交通費'],
    overtime: ['派車單號', '單位', '用車日期', '起訖時間', '類別', '住民', '醫療院所', '事由', '駕駛', '加班時數', '起訖時間'],
    driver: ['執行單號', '駕駛', '用車日期', '起訖時間', '派車單1', '住民', '醫療院所', '事由', '地點', '派車單2', '住民', '醫療院所', '事由', '地點', '里程數', '加班時數'],
  };

  for (const [section, headers] of Object.entries(expectedHeaders)) {
    assert.deepEqual(getReportExportColumns(reportExportColumns[section]).map((column) => column.header), headers);
    assert.equal(reportExportColumns[section].some((column) => ['executionNo', 'slotNo', 'destinationChangeReason'].includes(column.key)), section === 'driver');
  }
});

test('driver report puts two shared dispatches in one execution row and counts round-trip mileage once', () => {
  const rows = buildDriverReportRows([
    {
      executionNo: '1214-01', legId: 11, slotNo: 1, date: '2026-12-14', drivers: '王駕駛', plates: 'ABC-123',
      distance: 10, dispatchDetails: [
        { dispatchId: 2, dispatchNo: 'A115-0002', resident: '蔣金葉', clinic: '秀傳', reason: '門診', location: '彰基' },
        { dispatchId: 3, dispatchNo: 'A115-0003', resident: '陳厚', clinic: '彰基', reason: '門診', location: '彰基' },
      ],
    },
    {
      executionNo: '1214-02', legId: 12, slotNo: 2, date: '2026-12-14', drivers: '李駕駛', plates: 'DEF-456',
      distance: 9, dispatchDetails: [
        { dispatchId: 3, dispatchNo: 'A115-0003', resident: '陳厚', clinic: '彰基', reason: '門診', location: '彰基' },
        { dispatchId: 2, dispatchNo: 'A115-0002', resident: '蔣金葉', clinic: '秀傳', reason: '門診', location: '彰基' },
      ],
    },
  ]);
  const result = applyDriverReportMileage(rows, rows);

  assert.deepEqual(result.map((row) => [row.dispatchNo1, row.dispatchNo2, row.mileage]), [
    ['A115-0002', 'A115-0003', 19],
    ['A115-0002', 'A115-0003', 0],
  ]);
  assert.equal(result[0].resident1, '蔣金葉');
  assert.equal(result[0].resident2, '陳厚');
});

test('driver report keeps unshared mileage separate and preserves group totals when filters hide a row', () => {
  const rows = buildDriverReportRows([
    {
      executionNo: '1214-01', legId: 11, slotNo: 1, date: '2026-12-14', drivers: '王駕駛', plates: 'ABC-123',
      distance: 10, dispatchDetails: [{ dispatchId: 2, dispatchNo: 'A115-0002', resident: '蔣金葉' }, { dispatchId: 3, dispatchNo: 'A115-0003', resident: '陳厚' }],
    },
    {
      executionNo: '1214-02', legId: 12, slotNo: 2, date: '2026-12-14', drivers: '王駕駛', plates: 'ABC-123',
      distance: 9, dispatchDetails: [{ dispatchId: 3, dispatchNo: 'A115-0003', resident: '陳厚' }, { dispatchId: 2, dispatchNo: 'A115-0002', resident: '蔣金葉' }],
    },
    {
      executionNo: '1214-03', legId: 13, slotNo: 1, date: '2026-12-14', drivers: '李駕駛', plates: 'DEF-456',
      distance: 7, dispatchDetails: [{ dispatchId: 4, dispatchNo: 'A115-0004', resident: '黃永承' }],
    },
  ]);
  const filtered = applyDriverReportMileage(rows, rows.slice(1));

  assert.deepEqual(filtered.map((row) => row.mileage), [19, 7]);
  assert.equal(applyDriverReportMileage(rows.slice(2), rows.slice(2))[0].mileage, 7);
});

test('driver report leaves shared round-trip mileage blank when either direction is unknown', () => {
  const rows = buildDriverReportRows([
    { legId: 11, slotNo: 1, distance: 10, dispatchDetails: [{ dispatchId: 2 }, { dispatchId: 3 }] },
    { legId: 12, slotNo: 2, distance: null, dispatchDetails: [{ dispatchId: 2 }, { dispatchId: 3 }] },
  ]);

  assert.deepEqual(applyDriverReportMileage(rows, rows).map((row) => row.mileage), [null, null]);
});
