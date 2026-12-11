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
    { header: '派車單號', key: 'dispatchNos' },
    { header: '用車日期', key: 'date' },
    { header: '起訖時間', key: 'tripTime' },
    { header: '住民', key: 'names' },
    { header: '醫療院所', key: 'clinic' },
    { header: '事由', key: 'reason' },
    { header: '車號', key: 'plates' },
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
