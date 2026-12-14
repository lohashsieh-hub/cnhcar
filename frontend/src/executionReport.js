export const reportExportColumns = {
  execution: [
    { header: '派車單號', key: 'dispatchNos' },
    { header: '單位', key: 'unitNames' },
    { header: '用車日期', key: 'date' },
    { header: '起訖時間', key: 'tripTime' },
    { header: '類別', key: 'category' },
    { header: '住民', key: 'names' },
    { header: '醫療院所', key: 'clinic' },
    { header: '事由', key: 'reason' },
    { header: '地點', key: 'location' },
    { header: '共乘1', key: 'coPassenger1' },
    { header: '共乘2', key: 'coPassenger2' },
    { header: '車號', key: 'plates' },
    { header: '里程數', key: 'mileage' },
    { header: '交通費', key: 'fee' },
    { header: '加油數', key: 'fuel' },
    { header: '加班時數', key: 'paperOvertime' },
  ],
  traffic: [
    { header: '派車單號', key: 'dispatchNos' },
    { header: '單位', key: 'unitNames' },
    { header: '用車日期', key: 'date' },
    { header: '起訖時間', key: 'tripTime' },
    { header: '類別', key: 'category' },
    { header: '案號', key: 'caseNos' },
    { header: '住民', key: 'names' },
    { header: '醫療院所', key: 'clinic' },
    { header: '共乘1', key: 'coPassenger1' },
    { header: '共乘2', key: 'coPassenger2' },
    { header: '交通費', key: 'fee' },
  ],
  overtime: [
    { header: '派車單號', key: 'dispatchNos' },
    { header: '單位', key: 'unitNames' },
    { header: '用車日期', key: 'date' },
    { header: '起訖時間', key: 'tripTime' },
    { header: '類別', key: 'category' },
    { header: '案號', key: 'caseNos' },
    { header: '住民', key: 'names' },
    { header: '醫療院所', key: 'clinic' },
    { header: '事由', key: 'reason' },
    { header: '地點', key: 'location' },
    { header: '駕駛', key: 'drivers' },
    { header: '加班時數', key: 'hours' },
    { header: '加班起訖時間', key: 'overtimeTimeRange' },
  ],
  driver: [
    { header: '執行單號', key: 'executionNo' },
    { header: '駕駛', key: 'drivers' },
    { header: '用車日期', key: 'date' },
    { header: '起訖時間', key: 'tripTime' },
    { header: '派車單號', key: 'dispatchNos' },
    { header: '案號', key: 'caseNos' },
    { header: '住民', key: 'names' },
    { header: '醫療院所', key: 'clinic' },
    { header: '事由', key: 'reason' },
    { header: '地點', key: 'location' },
    { header: '交通費', key: 'fee' },
  ],
};

export function getDispatchLocationDetails(dispatches = []) {
  const locationsById = new Map();
  for (const dispatch of dispatches) {
    const destination = String(dispatch.destination || '').trim();
    if (!destination) continue;
    const id = dispatch.dispatchLegId ?? dispatch.id ?? `${dispatch.requestNo || ''}-${destination}`;
    if (locationsById.has(id)) continue;
    locationsById.set(id, {
      id,
      destination,
      destinationChangeReason: String(dispatch.destinationChangeReason || '').trim(),
    });
  }
  return [...locationsById.values()];
}

export function getSharedLegMileageRepresentatives(executions) {
  const parents = new Map();
  const add = (id) => {
    const numericId = Number(id);
    if (!parents.has(numericId)) parents.set(numericId, numericId);
  };
  const find = (id) => {
    const numericId = Number(id);
    add(numericId);
    const parent = parents.get(numericId);
    if (parent !== numericId) parents.set(numericId, find(parent));
    return parents.get(numericId);
  };
  const union = (firstId, secondId) => {
    const firstRoot = find(firstId);
    const secondRoot = find(secondId);
    if (firstRoot !== secondRoot) parents.set(Math.max(firstRoot, secondRoot), Math.min(firstRoot, secondRoot));
  };

  for (const execution of executions) {
    for (const leg of execution.legs || []) {
      add(leg.id);
      for (const shared of leg.sharedExecutions || []) {
        union(leg.id, shared.sharedExecutionLegId);
      }
    }
  }

  const minimumCompletedLegByGroup = new Map();
  for (const execution of executions) {
    if (execution.status !== 'completed') continue;
    for (const leg of execution.legs || []) {
      const group = find(leg.id);
      const current = minimumCompletedLegByGroup.get(group);
      if (current == null || Number(leg.id) < current) minimumCompletedLegByGroup.set(group, Number(leg.id));
    }
  }

  const representatives = new Map();
  for (const execution of executions) {
    if (execution.status !== 'completed') continue;
    for (const leg of execution.legs || []) {
      representatives.set(Number(leg.id), minimumCompletedLegByGroup.get(find(leg.id)));
    }
  }
  return representatives;
}

export function getSharedLegMileageGroup(leg, representatives) {
  if (!(leg.sharedExecutions || []).length) return null;
  return representatives.get(Number(leg.id)) ?? Number(leg.id);
}

export function deduplicateSharedLegMileages(rows) {
  const visibleRepresentativeByGroup = new Map();
  for (const row of rows) {
    if (row.sharedMileageGroup == null) continue;
    const current = visibleRepresentativeByGroup.get(row.sharedMileageGroup);
    if (current == null || row.legId < current) visibleRepresentativeByGroup.set(row.sharedMileageGroup, row.legId);
  }
  return rows.map((row) => ({
    ...row,
    mileageDeduplicated: row.sharedMileageGroup != null && visibleRepresentativeByGroup.get(row.sharedMileageGroup) !== row.legId,
    mileage: row.sharedMileageGroup == null || visibleRepresentativeByGroup.get(row.sharedMileageGroup) === row.legId ? row.distance : null,
  }));
}

export function buildDispatchOrderReportRows(rows) {
  return rows.flatMap((row) => {
    const dispatchDetails = [...(row.dispatchDetails || [])]
      .sort((first, second) => String(first.dispatchNo || '').localeCompare(String(second.dispatchNo || ''), 'zh-TW'));
    if (!dispatchDetails.length) return [row];

    return dispatchDetails.map((dispatch) => {
      const value = (key, fallbackKey = key) => dispatch[key] ?? (dispatchDetails.length === 1 ? row[fallbackKey] : '');
      const actualTripTime = row.actualTripTime ?? row.tripTime;
      return {
        ...row,
        dispatchOrderId: dispatch.dispatchId ?? dispatch.id ?? dispatch.dispatchNo,
        dispatchNos: dispatch.dispatchNo || '',
        dispatchDetails: [dispatch],
        unitNames: value('unitNames'),
        caseNos: value('caseNos'),
        names: value('resident'),
        clinic: value('clinic'),
        reason: value('reason'),
        category: value('category'),
        route: value('location'),
        location: value('location'),
        destinationChangeReason: value('destinationChangeReason'),
        coPassenger1: value('coPassenger1') ?? '',
        coPassenger2: value('coPassenger2') ?? '',
        tripTime: value('scheduledTripTime') || row.scheduledTripTime || row.tripTime,
        actualTripTime,
        distance: value('mileage', 'distance'),
        mileage: value('mileage', 'distance'),
        fee: value('transportFee', 'fee'),
        fuel: value('fuelLiters', 'fuel'),
        paperOvertime: value('paperOvertime'),
        hasTrafficFee: value('transportFee') !== '' && value('transportFee') != null,
        keywordText: `${row.executionNo || ''} ${dispatch.dispatchNo || ''} ${value('caseNos')} ${value('resident')} ${row.drivers || ''} ${value('location')}`.toLowerCase(),
      };
    });
  });
}

export function mergeDispatchOrderReportRows(rows) {
  const grouped = new Map();
  rows.forEach((row, index) => {
    const key = row.dispatchOrderId == null ? `row-${index}` : String(row.dispatchOrderId);
    const group = grouped.get(key) || [];
    group.push(row);
    grouped.set(key, group);
  });

  const mergeText = (values) => [...new Set(values
    .flatMap((value) => String(value || '').split('、'))
    .map((value) => value.trim())
    .filter(Boolean))].join('、');
  const sum = (group, key) => {
    const values = group.map((row) => row[key]).filter((value) => value != null && value !== '').map(Number).filter(Number.isFinite);
    return values.length ? values.reduce((total, value) => total + value, 0) : null;
  };
  const textFields = [
    'executionNo', 'dispatchNos', 'unitNames', 'tripTime', 'actualTripTime', 'caseNos', 'names', 'drivers', 'plates',
    'route', 'location', 'destinationChangeReason', 'category', 'clinic', 'reason', 'coPassenger1', 'coPassenger2',
    'keywordText',
  ];

  return [...grouped.values()].map((group) => {
    const row = { ...group[0] };
    for (const field of textFields) row[field] = mergeText(group.map((item) => item[field]));
    for (const field of ['mileage', 'fee', 'fuel', 'paperOvertime']) row[field] = sum(group, field);
    row.distance = row.mileage;
    row.hasTrafficFee = group.some((item) => item.hasTrafficFee) || Number(row.fee) > 0;
    row.mileageDeduplicated = false;
    row.dispatchDetails = [...new Map(group.flatMap((item) => item.dispatchDetails || [])
      .map((dispatch) => [String(dispatch.dispatchId ?? dispatch.id ?? dispatch.dispatchNo), dispatch])).values()];
    row.legs = [...new Map(group.flatMap((item) => item.legs || []).map((leg) => [Number(leg.id), leg])).values()];
    return row;
  });
}

export function getOvertimeDispatchDetail(overtime, dispatchDetails) {
  const uniqueDetails = [...new Map(dispatchDetails.map((dispatch) => [
    String(dispatch.dispatchId ?? dispatch.id ?? dispatch.dispatchNo),
    dispatch,
  ])).values()];
  const dispatchId = Number(overtime.dispatch_id);
  if (Number.isInteger(dispatchId) && dispatchId > 0) {
    return uniqueDetails.find((dispatch) => Number(dispatch.dispatchId ?? dispatch.id) === dispatchId) || null;
  }
  return uniqueDetails.length === 1 ? uniqueDetails[0] : null;
}

export function buildDriverReportRows(rows) {
  return rows.flatMap((row) => {
    const dispatchDetails = [...(row.dispatchDetails || [])]
      .sort((first, second) => String(first.dispatchNo || '').localeCompare(String(second.dispatchNo || ''), 'zh-TW'));
    if (!dispatchDetails.length) return [row];
    return dispatchDetails.map((dispatch) => ({
      ...row,
      dispatchOrderId: dispatch.dispatchId ?? dispatch.id ?? dispatch.dispatchNo,
      dispatchNos: dispatch.dispatchNo || '',
      dispatchDetails: [dispatch],
      unitNames: dispatch.unitNames || '',
      caseNos: dispatch.caseNos || '',
      names: dispatch.resident || '',
      clinic: dispatch.clinic || '',
      reason: dispatch.reason || '',
      route: dispatch.location || '',
      location: dispatch.location || '',
      coPassenger1: dispatch.coPassenger1 || '',
      coPassenger2: dispatch.coPassenger2 || '',
      mileage: dispatch.mileage ?? null,
      fee: dispatch.transportFee ?? null,
      tripTime: row.actualTripTime ?? row.tripTime,
      keywordText: `${row.executionNo || ''} ${dispatch.dispatchNo || ''} ${dispatch.caseNos || ''} ${dispatch.resident || ''} ${row.drivers || ''} ${dispatch.location || ''}`.toLowerCase(),
    }));
  });
}

export function applyDriverReportMileage(allRows, visibleRows) {
  return visibleRows.map((row) => ({ ...row, mileage: row.mileage ?? null }));
}

export function getReportExportColumns(columns) {
  return columns;
}

export function getReportExportRows(rows) {
  return rows;
}
