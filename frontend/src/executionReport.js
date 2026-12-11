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
    .filter((column) => column.key !== 'destinationChangeReason')
    .map((column) => column.key === 'route' ? { ...column, header: '地點' } : column);
}
