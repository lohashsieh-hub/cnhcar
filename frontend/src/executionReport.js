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
    { header: '起始時間', key: 'startTime' },
    { header: '派車單1', key: 'dispatch1No' },
    { header: '案號', key: 'dispatch1CaseNos' },
    { header: '住民', key: 'dispatch1Names' },
    { header: '醫療院所', key: 'dispatch1Clinic' },
    { header: '事由', key: 'dispatch1Reason' },
    { header: '地點', key: 'dispatch1Location' },
    { header: '交通費', key: 'dispatch1Fee' },
    { header: '派車單2', key: 'dispatch2No' },
    { header: '案號', key: 'dispatch2CaseNos' },
    { header: '住民', key: 'dispatch2Names' },
    { header: '醫療院所', key: 'dispatch2Clinic' },
    { header: '事由', key: 'dispatch2Reason' },
    { header: '地點', key: 'dispatch2Location' },
    { header: '交通費', key: 'dispatch2Fee' },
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
  const representativeByGroup = new Map();
  const completedLegIds = new Set();
  for (const execution of executions) {
    if (execution.status !== 'completed') continue;
    for (const leg of execution.legs || []) {
      completedLegIds.add(Number(leg.id));
      const group = find(leg.id);
      const current = minimumCompletedLegByGroup.get(group);
      if (current == null || Number(leg.id) < current) minimumCompletedLegByGroup.set(group, Number(leg.id));
    }
  }
  for (const execution of executions) {
    if (execution.status !== 'completed') continue;
    for (const leg of execution.legs || []) {
      for (const shared of leg.sharedExecutions || []) {
        const representativeId = Number(shared.mileageRepresentativeLegId);
        if (completedLegIds.has(representativeId)) {
          representativeByGroup.set(find(leg.id), representativeId);
        }
      }
    }
  }

  const representatives = new Map();
  for (const execution of executions) {
    if (execution.status !== 'completed') continue;
    for (const leg of execution.legs || []) {
      const group = find(leg.id);
      representatives.set(Number(leg.id), representativeByGroup.get(group) ?? minimumCompletedLegByGroup.get(group));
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
    const recordedMileageRepresentative = dispatchDetails.find((dispatch) => dispatch.mileage !== '' && dispatch.mileage != null);
    const mileageRepresentative = recordedMileageRepresentative || (row.distance != null ? dispatchDetails[0] : null);
    const mileageRepresentativeId = mileageRepresentative
      ? String(mileageRepresentative.dispatchId ?? mileageRepresentative.id ?? mileageRepresentative.dispatchNo)
      : null;

    return dispatchDetails.map((dispatch) => {
      const value = (key, fallbackKey = key) => dispatch[key] ?? (dispatchDetails.length === 1 ? row[fallbackKey] : '');
      const actualTripTime = row.actualTripTime ?? row.tripTime;
      const dispatchId = String(dispatch.dispatchId ?? dispatch.id ?? dispatch.dispatchNo);
      const dispatchMileage = value('mileage', 'distance');
      const reportMileage = mileageRepresentativeId == null
        ? dispatchMileage
        : dispatchId === mileageRepresentativeId
          ? dispatchMileage === '' || dispatchMileage == null ? row.distance ?? null : dispatchMileage
          : 0;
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
        distance: reportMileage,
        mileage: reportMileage,
        fee: value('transportFee', 'fee'),
        fuel: value('fuelLiters', 'fuel'),
        paperOvertime: value('paperOvertime'),
        trafficEligible: dispatch.trafficEligible !== false,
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
    row.trafficEligible = group.some((item) => item.trafficEligible !== false);
    row.mileageDeduplicated = false;
    row.dispatchDetails = [...new Map(group.flatMap((item) => item.dispatchDetails || [])
      .map((dispatch) => [String(dispatch.dispatchId ?? dispatch.id ?? dispatch.dispatchNo), dispatch])).values()];
    row.legs = [...new Map(group.flatMap((item) => item.legs || []).map((leg) => [Number(leg.id), leg])).values()];
    return row;
  });
}

export function estimateDispatchTransportFee(dispatchId, baseTransportFee, executions, currentExecutionId, currentLeg) {
  if (baseTransportFee === '' || baseTransportFee == null || !Number.isFinite(Number(baseTransportFee))) return null;
  const selectedId = Number(dispatchId);
  const trips = [];
  for (const execution of executions) {
    if (execution.status === 'cancelled') continue;
    const legs = Number(execution.id) === Number(currentExecutionId) ? [currentLeg] : execution.legs || [];
    for (const leg of legs) {
      const dispatchIds = [...new Set((leg?.dispatches || []).map((dispatch) => Number(dispatch.id || dispatch.dispatchId)))].sort((a, b) => a - b);
      if (dispatchIds.includes(selectedId)) trips.push({
        executionId: Number(execution.id),
        createdAt: execution.created_at || execution.createdAt || '',
        dispatchIds,
      });
    }
  }
  trips.sort((first, second) => String(first.createdAt).localeCompare(String(second.createdAt))
    || first.executionId - second.executionId);
  if (!trips.length) return null;
  const totalCents = Math.round(Number(baseTransportFee) * 100);
  const baseCents = Math.floor(totalCents / trips.length);
  const tripRemainder = totalCents % trips.length;
  const amountCents = trips.reduce((total, trip, index) => {
    const tripCents = baseCents + (index < tripRemainder ? 1 : 0);
    const dispatchPosition = trip.dispatchIds.indexOf(selectedId);
    const sharedBaseCents = Math.floor(tripCents / trip.dispatchIds.length);
    const sharedRemainder = tripCents % trip.dispatchIds.length;
    return total + sharedBaseCents + (dispatchPosition < sharedRemainder ? 1 : 0);
  }, 0);
  return amountCents / 100;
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
  const executionGroups = new Map();
  for (const row of rows) {
    const executionId = row.executionId ?? row.executionNo ?? row.legId ?? row.id;
    const group = executionGroups.get(String(executionId)) || { rows: [], dispatches: new Map() };
    group.rows.push(row);
    for (const dispatch of row.dispatchDetails || []) {
      const dispatchId = dispatch.dispatchId ?? dispatch.id ?? dispatch.dispatchNo;
      const key = String(dispatchId ?? '');
      const dispatchRows = group.dispatches.get(key) || [];
      dispatchRows.push({ ...dispatch, legId: row.legId ?? row.id });
      group.dispatches.set(key, dispatchRows);
    }
    executionGroups.set(String(executionId), group);
  }

  const mergeText = (values) => [...new Set(values
    .flatMap((value) => String(value || '').split('、'))
    .map((value) => value.trim())
    .filter(Boolean))].join('、');
  const sumValues = (values) => {
    const numbers = values.filter((value) => value !== null && value !== undefined && value !== '').map(Number);
    return numbers.length ? numbers.reduce((total, value) => total + value, 0) : null;
  };
  const startClock = (value) => String(value || '').match(/\b\d{1,2}:\d{2}\b/)?.[0] || '';
  const result = [];
  for (const [executionId, group] of executionGroups) {
    const sourceRows = group.rows;
    const first = sourceRows[0];
    const dispatchDetails = [...group.dispatches.values()].map((dispatchRows) => {
      const dispatch = dispatchRows[0];
      const uniqueLegRows = [...new Map(dispatchRows.map((row) => [String(row.legId), row])).values()];
      return {
        ...dispatch,
        dispatchNo: dispatch.dispatchNo || '',
        caseNos: mergeText(dispatchRows.map((row) => row.caseNos)),
        resident: mergeText(dispatchRows.map((row) => row.resident)),
        clinic: mergeText(dispatchRows.map((row) => row.clinic)),
        reason: mergeText(dispatchRows.map((row) => row.reason)),
        location: mergeText(dispatchRows.map((row) => row.location)),
        transportFee: sumValues(uniqueLegRows.map((row) => row.transportFee)),
      };
    }).sort((firstDispatch, secondDispatch) => String(firstDispatch.dispatchNo || '')
      .localeCompare(String(secondDispatch.dispatchNo || ''), 'zh-TW'));

    const uniqueLegRows = [...new Map(sourceRows.map((row) => [String(row.legId ?? row.id), row])).values()];
    const mileage = sumValues(uniqueLegRows.map((row) => {
      if (row.distance !== null && row.distance !== undefined && row.distance !== '') return row.distance;
      const linkedMileages = (row.dispatchDetails || []).map((dispatch) => dispatch.mileage)
        .filter((value) => value !== null && value !== undefined && value !== '');
      return linkedMileages.length ? linkedMileages[0] : null;
    }));
    const overtimeHours = sumValues(uniqueLegRows.map((row) => row.paperOvertime ?? row.overtimeHours));
    const sharedMileageGroup = sourceRows.find((row) => row.sharedMileageGroup != null)?.sharedMileageGroup ?? null;
    const keywordText = mergeText([
      ...sourceRows.map((row) => row.keywordText),
      ...dispatchDetails.flatMap((dispatch) => [dispatch.dispatchNo, dispatch.caseNos, dispatch.resident, dispatch.location]),
    ]).toLowerCase();
    const chunks = [];
    for (let index = 0; index < dispatchDetails.length; index += 2) {
      chunks.push(dispatchDetails.slice(index, index + 2));
    }
    if (!chunks.length) chunks.push([]);

    chunks.forEach((dispatchChunk, chunkIndex) => {
      const prefix = chunkIndex === 0;
      const row = {
        ...first,
        id: `${executionId}-${chunkIndex}`,
        executionId,
        executionNo: prefix ? first.executionNo || '' : '',
        drivers: prefix ? mergeText(sourceRows.map((item) => item.drivers)) : '',
        date: prefix ? first.date || '' : '',
        filterDate: first.date || '',
        startTime: prefix ? startClock(first.actualTripTime ?? first.tripTime) : '',
        tripTime: prefix ? first.actualTripTime ?? first.tripTime : '',
        mileage: prefix ? mileage : null,
        paperOvertime: prefix ? overtimeHours : null,
        overtimeHours: prefix ? overtimeHours : null,
        sharedMileageGroup,
        dispatchDetails: dispatchChunk,
        dispatchNos: dispatchChunk.map((dispatch) => dispatch.dispatchNo).filter(Boolean).join('、'),
        caseNos: dispatchChunk.map((dispatch) => dispatch.caseNos).filter(Boolean).join('、'),
        names: dispatchChunk.map((dispatch) => dispatch.resident).filter(Boolean).join('、'),
        clinic: dispatchChunk.map((dispatch) => dispatch.clinic).filter(Boolean).join('、'),
        reason: dispatchChunk.map((dispatch) => dispatch.reason).filter(Boolean).join('、'),
        location: dispatchChunk.map((dispatch) => dispatch.location).filter(Boolean).join('、'),
        fee: sumValues(dispatchChunk.map((dispatch) => dispatch.transportFee)),
        keywordText,
        legs: uniqueLegRows.flatMap((item) => item.legs || []),
      };
      dispatchChunk.forEach((dispatch, index) => {
        const number = index + 1;
        row[`dispatch${number}No`] = dispatch.dispatchNo;
        row[`dispatch${number}CaseNos`] = dispatch.caseNos;
        row[`dispatch${number}Names`] = dispatch.resident;
        row[`dispatch${number}Clinic`] = dispatch.clinic;
        row[`dispatch${number}Reason`] = dispatch.reason;
        row[`dispatch${number}Location`] = dispatch.location;
        row[`dispatch${number}Fee`] = dispatch.transportFee;
      });
      for (let index = dispatchChunk.length + 1; index <= 2; index += 1) {
        for (const field of ['No', 'CaseNos', 'Names', 'Clinic', 'Reason', 'Location', 'Fee']) {
          row[`dispatch${index}${field}`] = '';
        }
      }
      result.push(row);
    });
  }
  return result;
}

export function applyDriverReportMileage(_allRows, visibleRows) {
  const representativeByGroup = new Map();
  for (const row of visibleRows) {
    if (row.sharedMileageGroup == null || row.mileage == null) continue;
    if (!representativeByGroup.has(row.sharedMileageGroup)) {
      representativeByGroup.set(row.sharedMileageGroup, row.executionId);
    }
  }
  return visibleRows.map((row) => {
    const representative = row.sharedMileageGroup == null || representativeByGroup.get(row.sharedMileageGroup) === row.executionId;
    return {
      ...row,
      mileage: representative ? row.mileage ?? null : null,
      mileageDeduplicated: !representative && row.sharedMileageGroup != null,
    };
  });
}

export function getReportExportColumns(columns) {
  return columns;
}

export function getReportExportRows(rows) {
  return rows;
}
