export function shouldShowExecutionCreateCandidate({ executionCount, maxExecutionCount, executionLinks }) {
  if (!executionCount || !executionLinks.length) return true;

  const primary = executionLinks.find((link) => Number(link.slotNo) === 1);
  const secondary = executionLinks.find((link) => Number(link.slotNo) === 2);
  if (primary?.status === 'completed' && !secondary) return false;
  if (primary?.status === 'completed' && secondary?.status === 'completed') return false;
  if (maxExecutionCount === 1 && primary?.status === 'completed') return false;
  return true;
}

export function getCarpoolDispatchCandidates(dispatches, { executionDate, executionSlotNo, linkedDispatchIds }) {
  return dispatches.filter((dispatch) => (
    !dispatch.dailyItineraryType
    && dispatch.scheduledDate === executionDate
    && Number(dispatch.nextExecutionSlot) === Number(executionSlotNo)
    && !linkedDispatchIds.has(Number(dispatch.dispatchId))
  ));
}
