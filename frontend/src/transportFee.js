function isDepartmentChanghua(destination) {
  return String(destination || '').includes('部彰');
}

export function getDispatchDestination(dispatch) {
  return [
    dispatch.destination,
    ...(dispatch.requests || []).flatMap((request) => [
      request.destination,
      request.medicalInstitutionName || request.medical_institution_name,
    ]),
  ].find((value) => String(value || '').trim()) || '';
}

export function calculateTransportFee({
  vehicleType,
  requestCategories = [],
  destination = '',
  carpoolDestinations = [],
  executionSlotNo = 1,
  hasSecondExecution = false,
}) {
  const categories = new Set(requestCategories.filter(Boolean));
  if (categories.has('official_business') || categories.has('daycare')) return null;

  const department = isDepartmentChanghua(destination);
  const slotNo = Number(executionSlotNo) || 1;
  const roundTripMultiplier = hasSecondExecution ? 1 : 2;

  if (vehicleType === '復康巴士') {
    const baseFare = department ? 200 : 100;
    const hasCarpool = carpoolDestinations.length > 1;
    const discount = !hasCarpool
      ? 0
      : carpoolDestinations.every(isDepartmentChanghua) ? 100 : 50;
    return Math.max(0, baseFare - discount) * roundTripMultiplier;
  }

  if (vehicleType === '救護車') {
    const baseFare = department ? 1500 : 900;
    if (categories.has('discharge')) return slotNo === 1 ? baseFare : 0;
    if (categories.has('outpatient')) return baseFare * (hasSecondExecution ? 1 : 2);
    return 0;
  }

  return 0;
}

export function getAutomaticDispatchTransportFee(dispatch, leg, dispatches, dispatchCandidates, vehicles) {
  const candidate = dispatchCandidates.find((item) =>
    Number(item.dispatchId) === Number(dispatch.id || dispatch.dispatchId));
  const vehicle = vehicles.find((item) => Number(item.id) === Number(leg.vehicleId));
  const requests = dispatch.requests || [];

  return calculateTransportFee({
    vehicleType: vehicle?.vehicle_type || leg.vehicleType || '',
    requestCategories: requests.map((request) => request.requestCategory || request.request_category),
    destination: getDispatchDestination(dispatch),
    carpoolDestinations: dispatches.map(getDispatchDestination),
    executionSlotNo: dispatch.executionSlotNo || leg.slotNo || 1,
    hasSecondExecution: Boolean(candidate?.executionLinks?.some((link) =>
      Number(link.slotNo) === 2 && link.active && link.status !== 'cancelled')),
  });
}
