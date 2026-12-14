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
    { header: '共乘1', key: 'coPassenger1' },
    { header: '共乘2', key: 'coPassenger2' },
    { header: '駕駛', key: 'drivers' },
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
    { header: '住民', key: 'names' },
    { header: '醫療院所', key: 'clinic' },
    { header: '事由', key: 'reason' },
    { header: '駕駛', key: 'drivers' },
    { header: '加班時數', key: 'hours' },
    { header: '起訖時間', key: 'overtimeTimeRange' },
  ],
  driver: [
    { header: '執行單號', key: 'executionNo' },
    { header: '駕駛', key: 'drivers' },
    { header: '用車日期', key: 'date' },
    { header: '起訖時間', key: 'tripTime' },
    { header: '派車單1', key: 'dispatchNo1' },
    { header: '住民', key: 'resident1' },
    { header: '醫療院所', key: 'clinic1' },
    { header: '事由', key: 'reason1' },
    { header: '地點', key: 'location1' },
    { header: '派車單2', key: 'dispatchNo2' },
    { header: '住民', key: 'resident2' },
    { header: '醫療院所', key: 'clinic2' },
    { header: '事由', key: 'reason2' },
    { header: '地點', key: 'location2' },
    { header: '里程數', key: 'mileage' },
    { header: '加班時數', key: 'paperOvertime' },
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

    return dispatchDetails.map((dispatch, index) => {
      const ownsSharedAmounts = index === 0;
      const value = (key) => dispatch[key] || (dispatchDetails.length === 1 ? row[key] : '');
      const mileage = ownsSharedAmounts ? row.distance : row.distance == null ? null : 0;
      const sharedPassenger = row.coPassenger1 || row.coPassenger2;
      const carpoolPassengers = dispatchDetails.length > 1
        ? [dispatchDetails[0].resident, dispatchDetails[1]?.resident]
        : sharedPassenger
          ? [dispatch.resident, sharedPassenger]
          : [];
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
        destinationChangeReason: value('destinationChangeReason'),
        coPassenger1: carpoolPassengers[0] || '',
        coPassenger2: carpoolPassengers[1] || '',
        distance: mileage,
        mileage,
        fee: ownsSharedAmounts ? row.fee : 0,
        fuel: ownsSharedAmounts ? row.fuel : 0,
        paperOvertime: ownsSharedAmounts ? row.paperOvertime : 0,
        hours: ownsSharedAmounts ? row.hours : 0,
        hasTrafficFee: Number(row.fee) > 0,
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
    'executionNo', 'dispatchNos', 'unitNames', 'tripTime', 'caseNos', 'names', 'drivers', 'plates',
    'route', 'destinationChangeReason', 'category', 'clinic', 'reason', 'coPassenger1', 'coPassenger2',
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
  const reportRows = rows.map((row) => {
    const dispatchDetails = [...(row.dispatchDetails || [])]
      .sort((first, second) => String(first.dispatchNo || '').localeCompare(String(second.dispatchNo || ''), 'zh-TW'));
    const first = dispatchDetails[0] || {};
    const second = dispatchDetails[1] || {};
    const dispatchIds = dispatchDetails.map((dispatch) => Number(dispatch.dispatchId)).filter(Number.isInteger);
    const sharedRoundTripKey = dispatchDetails.length === 2 && dispatchIds.length === 2
      ? JSON.stringify(dispatchIds.sort((a, b) => a - b))
      : null;

    return {
      ...row,
      dispatchNo1: first.dispatchNo || '',
      resident1: first.resident || '',
      clinic1: first.clinic || '',
      reason1: first.reason || '',
      location1: first.location || '',
      dispatchNo2: second.dispatchNo || '',
      resident2: second.resident || '',
      clinic2: second.clinic || '',
      reason2: second.reason || '',
      location2: second.location || '',
      sharedRoundTripKey,
      mileage: row.distance,
    };
  });

  const groups = new Map();
  for (const row of reportRows) {
    if (!row.sharedRoundTripKey) continue;
    const group = groups.get(row.sharedRoundTripKey) || [];
    group.push(row);
    groups.set(row.sharedRoundTripKey, group);
  }

  for (const group of groups.values()) {
    const distances = group.map((row) => row.distance);
    const total = distances.length && distances.every((distance) => distance != null)
      ? distances.reduce((sum, distance) => sum + Number(distance), 0)
      : null;
    for (const row of group) row.sharedRoundTripMileage = total;
  }

  return reportRows;
}

export function applyDriverReportMileage(allRows, visibleRows) {
  const totalsByGroup = new Map();
  for (const row of allRows) {
    if (row.sharedRoundTripKey) totalsByGroup.set(row.sharedRoundTripKey, row.sharedRoundTripMileage);
  }

  const visibleGroups = new Map();
  for (const row of visibleRows) {
    if (!row.sharedRoundTripKey) continue;
    const group = visibleGroups.get(row.sharedRoundTripKey) || [];
    group.push(row);
    visibleGroups.set(row.sharedRoundTripKey, group);
  }

  const representativeByGroup = new Map();
  for (const [groupKey, group] of visibleGroups) {
    const representative = [...group].sort((first, second) => Number(first.slotNo) - Number(second.slotNo) || Number(first.legId) - Number(second.legId))[0];
    representativeByGroup.set(groupKey, representative.legId);
  }

  return visibleRows.map((row) => {
    if (!row.sharedRoundTripKey) return { ...row, mileage: row.distance };
    const total = totalsByGroup.get(row.sharedRoundTripKey);
    return {
      ...row,
      mileage: representativeByGroup.get(row.sharedRoundTripKey) === row.legId ? total : total == null ? null : 0,
      mileageDeduplicated: representativeByGroup.get(row.sharedRoundTripKey) !== row.legId,
    };
  });
}

export function getReportExportColumns(columns) {
  return columns
    .filter((column) => column.key !== 'destinationChangeReason' && column.key !== 'route');
}

export function getReportExportRows(rows) {
  return rows.map((row) => ({
    ...row,
    clinic: row.route || row.clinic,
  }));
}
