import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDriverReportMileage,
  buildDispatchOrderReportRows,
  buildDriverReportRows,
  deduplicateSharedLegMileages,
  estimateDispatchTransportFee,
  getDispatchLocationDetails,
  getOvertimeDispatchDetail,
  getReportExportColumns,
  getReportExportRows,
  getSharedLegMileageRepresentatives,
  getSharedLegMileageGroup,
  mergeDispatchOrderReportRows,
  reportExportColumns,
} from './executionReport.js';

test('creates one report row per dispatch order with its own fare and shared-leg values', () => {
  const rows = buildDispatchOrderReportRows([{
    id: 'execution-1-leg-1',
    executionNo: 'B115-0001',
    distance: 10,
    fee: 100,
    fuel: 5,
    paperOvertime: 1,
    hours: 2,
    dispatchDetails: [
      { dispatchId: 2, dispatchNo: 'A115-0002', resident: '乙', unitNames: '乙單位', caseNos: '乙案', clinic: '乙院', reason: '乙事由', category: '門診', location: '乙院', coPassenger1: '甲', transportFee: 40, mileage: 10, fuelLiters: null, paperOvertime: 0 },
      { dispatchId: 1, dispatchNo: 'A115-0001', resident: '甲', unitNames: '甲單位', caseNos: '甲案', clinic: '甲院', reason: '甲事由', category: '門診', location: '甲院', coPassenger1: '乙', transportFee: 60, mileage: 10, fuelLiters: 5, paperOvertime: 1 },
    ],
  }]);

  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.dispatchNos), ['A115-0001', 'A115-0002']);
  assert.deepEqual(rows.map((row) => [row.names, row.unitNames, row.caseNos, row.clinic]), [
    ['甲', '甲單位', '甲案', '甲院'],
    ['乙', '乙單位', '乙案', '乙院'],
  ]);
  assert.deepEqual(rows.map((row) => [row.coPassenger1, row.coPassenger2]), [['乙', ''], ['甲', '']]);
  assert.deepEqual(rows.map((row) => [row.mileage, row.fee, row.fuel, row.paperOvertime]), [
    [10, 60, 5, 1],
    [0, 40, '', 0],
  ]);
  assert.deepEqual(rows.map((row) => row.hasTrafficFee), [true, true]);
});

test('keeps a solo dispatch as one row without carpool passengers', () => {
  const rows = buildDispatchOrderReportRows([{
    distance: 7,
    fee: 50,
    dispatchDetails: [{ dispatchId: 1, dispatchNo: 'A115-0001', resident: '甲' }],
  }]);

  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].coPassenger1, rows[0].coPassenger2], ['', '']);
  assert.deepEqual([rows[0].mileage, rows[0].fee], [7, 50]);
});

test('keeps fixed daycare itinerary rows fee-free with the configured reason and location', () => {
  const [row] = buildDispatchOrderReportRows([{
    id: 'execution-1-leg-1',
    distance: 12,
    fee: '',
    dispatchDetails: [{
      dispatchId: 1,
      dispatchNo: 'A115-0001',
      resident: '',
      category: '日照',
      reason: '接日照',
      location: '市區',
      transportFee: '',
      mileage: 12,
    }],
  }]);

  assert.deepEqual([row.category, row.reason, row.location, row.names, row.fee, row.mileage], ['日照', '接日照', '市區', '', '', 12]);
  assert.equal(row.hasTrafficFee, false);
});

test('merges trip-indexed companion names, fees and mileage by dispatch order', () => {
  const firstExecutionRows = buildDispatchOrderReportRows([{ legId: 1, distance: 9, fee: 200, dispatchDetails: [
      { dispatchId: 1, dispatchNo: 'A115-0001', resident: '甲', transportFee: 50, mileage: 9, coPassenger1: '乙' },
      { dispatchId: 2, dispatchNo: 'A115-0002', resident: '乙', transportFee: 50, mileage: null, coPassenger1: '甲' },
    ] }]).map((row) => ({ ...row, tripTime: '08:30–09:05' }));
  const secondExecutionRows = buildDispatchOrderReportRows([{ legId: 2, distance: 10, fee: 200, dispatchDetails: [
      { dispatchId: 1, dispatchNo: 'A115-0001', resident: '甲', transportFee: 100, mileage: null, coPassenger2: '丙' },
      { dispatchId: 2, dispatchNo: 'A115-0002', resident: '乙', transportFee: 100, mileage: 10, coPassenger2: '丁' },
    ] }]).map((row) => ({ ...row, tripTime: '09:38–10:13' }));
  const merged = mergeDispatchOrderReportRows([...firstExecutionRows, ...secondExecutionRows]);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.map((row) => [row.dispatchNos, row.mileage]), [
    ['A115-0001', 9],
    ['A115-0002', 10],
  ]);
  assert.deepEqual(merged.map((row) => row.fee), [150, 150]);
  assert.deepEqual(merged.map((row) => [row.coPassenger1, row.coPassenger2]), [['乙', '丙'], ['甲', '丁']]);
  assert.equal(merged[0].tripTime, '08:30–09:05、09:38–10:13');
});

test('uses each execution mileage once for carpool dispatch totals without per-dispatch mileage input', () => {
  const rows = mergeDispatchOrderReportRows(buildDispatchOrderReportRows([
    {
      legId: 1,
      distance: 8,
      dispatchDetails: [
        { dispatchId: 1, dispatchNo: 'A115-0001', resident: '甲' },
        { dispatchId: 2, dispatchNo: 'A115-0002', resident: '乙' },
      ],
    },
    {
      legId: 2,
      distance: 11,
      dispatchDetails: [
        { dispatchId: 1, dispatchNo: 'A115-0001', resident: '甲' },
        { dispatchId: 2, dispatchNo: 'A115-0002', resident: '乙' },
      ],
    },
  ]));

  assert.deepEqual(rows.map((row) => [row.dispatchNos, row.mileage]), [
    ['A115-0001', 19],
    ['A115-0002', 0],
  ]);
});

test('estimates dispatch fees across one or two trips and splits shared trip amounts', () => {
  const executions = [
    {
      id: 1, executionNo: '1214-01', created_at: '2026-12-14T08:00:00',
      legs: [{ dispatches: [{ id: 1 }, { id: 2 }] }],
    },
    {
      id: 2, executionNo: '1214-02', created_at: '2026-12-14T10:00:00',
      legs: [{ dispatches: [{ id: 1 }] }],
    },
    {
      id: 3, executionNo: '1214-03', created_at: '2026-12-14T11:00:00',
      legs: [{ dispatches: [{ id: 3 }] }],
    },
  ];

  assert.equal(estimateDispatchTransportFee(1, 200, executions, 2, executions[1].legs[0]), 150);
  assert.equal(estimateDispatchTransportFee(2, 200, executions, 1, executions[0].legs[0]), 100);
  assert.equal(estimateDispatchTransportFee(3, 200, executions, 3, executions[2].legs[0]), 200);
  assert.equal(estimateDispatchTransportFee(1, '', executions, 1, executions[0].legs[0]), null);
});

test('selects only the overtime-linked dispatch and leaves ambiguous links unmatched', () => {
  const dispatches = [
    { dispatchId: 1, dispatchNo: 'A115-0001' },
    { dispatchId: 2, dispatchNo: 'A115-0002' },
  ];
  assert.equal(getOvertimeDispatchDetail({ dispatch_id: 2 }, dispatches), dispatches[1]);
  assert.equal(getOvertimeDispatchDetail({ dispatch_id: null }, dispatches), null);
  assert.equal(getOvertimeDispatchDetail({ dispatch_id: null }, dispatches.slice(0, 1)), dispatches[0]);
});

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

test('Excel columns keep medical institutions and destination locations separate', () => {
  const columns = getReportExportColumns([
    { key: 'clinic', header: '醫療院所' },
    { key: 'route', header: '實際地點' },
    { key: 'destinationChangeReason', header: '地點異動原因' },
    { key: 'mileage', header: '里程數' },
  ]);

  assert.deepEqual(columns, [
    { key: 'clinic', header: '醫療院所' },
    { key: 'route', header: '實際地點' },
    { key: 'destinationChangeReason', header: '地點異動原因' },
    { key: 'mileage', header: '里程數' },
  ]);
});

test('Excel preserves the medical institution and separate location values', () => {
  const rows = [
    { clinic: '彰基', route: '漢基' },
    { clinic: '彰基', route: '' },
  ];

  assert.deepEqual(getReportExportRows(rows).map((row) => row.clinic), ['彰基', '彰基']);
  assert.deepEqual(getReportExportRows(rows).map((row) => row.route), ['漢基', '']);
  assert.deepEqual(rows.map((row) => row.clinic), ['彰基', '彰基']);
});

test('Excel exports use exactly the four approved register column lists', () => {
  const expectedHeaders = {
    execution: ['派車單號', '單位', '用車日期', '起訖時間', '類別', '住民', '醫療院所', '事由', '地點', '共乘1', '共乘2', '車號', '里程數', '交通費', '加油數', '加班時數'],
    traffic: ['派車單號', '單位', '用車日期', '起訖時間', '類別', '案號', '住民', '醫療院所', '共乘1', '共乘2', '交通費'],
    overtime: ['派車單號', '單位', '用車日期', '起訖時間', '類別', '案號', '住民', '醫療院所', '事由', '地點', '駕駛', '加班時數', '加班起訖時間'],
    driver: ['執行單號', '駕駛', '用車日期', '起始時間', '派車單1', '案號', '住民', '醫療院所', '事由', '地點', '交通費', '派車單2', '案號', '住民', '醫療院所', '事由', '地點', '交通費', '里程數', '加班時數'],
  };

  for (const [section, headers] of Object.entries(expectedHeaders)) {
    assert.deepEqual(getReportExportColumns(reportExportColumns[section]).map((column) => column.header), headers);
    assert.equal(reportExportColumns[section].some((column) => ['executionNo', 'slotNo', 'destinationChangeReason'].includes(column.key)), section === 'driver');
  }
});

test('driver report puts both carpool dispatches on one execution row and counts the mileage once', () => {
  const rows = buildDriverReportRows([
    {
      executionId: 1, executionNo: '1214-01', legId: 11, date: '2026-12-14', drivers: '王駕駛', plates: 'ABC-123',
      tripTime: '08:30–10:13', distance: 10, paperOvertime: 1, dispatchDetails: [
        { dispatchId: 2, dispatchNo: 'A115-0002', caseNos: '案2', resident: '蔣金葉', clinic: '秀傳', reason: '門診', location: '秀傳', transportFee: 50, mileage: 10 },
        { dispatchId: 3, dispatchNo: 'A115-0003', caseNos: '案3', resident: '陳厚', clinic: '彰基', reason: '門診', location: '彰基', transportFee: 50, mileage: 10 },
      ],
    },
  ]);
  const result = applyDriverReportMileage(rows, rows);

  assert.equal(result.length, 1);
  assert.deepEqual([
    result[0].executionNo,
    result[0].drivers,
    result[0].date,
    result[0].startTime,
    result[0].dispatch1No,
    result[0].dispatch1Fee,
    result[0].dispatch2No,
    result[0].dispatch2Fee,
    result[0].mileage,
    result[0].paperOvertime,
  ], ['1214-01', '王駕駛', '2026-12-14', '08:30', 'A115-0002', 50, 'A115-0003', 50, 10, 1]);
});

test('driver report uses continuation rows beyond two dispatches without repeating trip totals', () => {
  const rows = buildDriverReportRows([
    {
      executionId: 9, executionNo: '1214-01', legId: 11, date: '2026-12-14',
      drivers: '王駕駛', actualTripTime: '08:30–10:13', distance: 10, paperOvertime: 1,
      dispatchDetails: [
        { dispatchId: 2, dispatchNo: 'A115-0002', resident: '甲', transportFee: 10 },
        { dispatchId: 3, dispatchNo: 'A115-0003', resident: '乙', transportFee: 20 },
        { dispatchId: 4, dispatchNo: 'A115-0004', resident: '丙', transportFee: 30 },
      ],
    },
  ]);

  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => [row.executionNo, row.date, row.filterDate, row.dispatch1No, row.dispatch2No, row.mileage, row.paperOvertime]), [
    ['1214-01', '2026-12-14', '2026-12-14', 'A115-0002', 'A115-0003', 10, 1],
    ['', '', '2026-12-14', 'A115-0004', '', null, null],
  ]);
});

test('driver report keeps one total mileage per execution and deduplicates shared trips', () => {
  const rows = buildDriverReportRows([
    {
      executionId: 1, executionNo: '1214-01', legId: 11, date: '2026-12-14', drivers: '王駕駛',
      distance: 10, sharedMileageGroup: 11, dispatchDetails: [{ dispatchId: 2, dispatchNo: 'A115-0002', resident: '蔣金葉', mileage: 10 }, { dispatchId: 3, dispatchNo: 'A115-0003', resident: '陳厚', mileage: 10 }],
    },
    {
      executionId: 2, executionNo: '1214-02', legId: 12, date: '2026-12-14', drivers: '王駕駛',
      distance: 10, sharedMileageGroup: 11, dispatchDetails: [{ dispatchId: 2, dispatchNo: 'A115-0002', resident: '蔣金葉', mileage: 10 }, { dispatchId: 3, dispatchNo: 'A115-0003', resident: '陳厚', mileage: 10 }],
    },
    {
      executionId: 3, executionNo: '1214-03', legId: 13, date: '2026-12-14', drivers: '李駕駛',
      distance: 7, dispatchDetails: [{ dispatchId: 4, dispatchNo: 'A115-0004', resident: '黃永承', mileage: 7 }],
    },
  ]);
  const result = applyDriverReportMileage(rows, rows);

  assert.deepEqual(result.map((row) => [row.executionNo, row.mileage, row.mileageDeduplicated]), [
    ['1214-01', 10, false],
    ['1214-02', null, true],
    ['1214-03', 7, false],
  ]);
  assert.deepEqual(applyDriverReportMileage(rows, rows.slice(1, 2)).map((row) => row.mileage), [10]);
});

test('driver report leaves mileage blank when it was not assigned to a dispatch', () => {
  const rows = buildDriverReportRows([
    { executionId: 1, legId: 11, distance: null, dispatchDetails: [{ dispatchId: 2, mileage: null }, { dispatchId: 3, mileage: null }] },
  ]);

  assert.deepEqual(applyDriverReportMileage(rows, rows).map((row) => row.mileage), [null]);
});
