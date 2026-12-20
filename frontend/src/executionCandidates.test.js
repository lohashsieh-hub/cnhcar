import test from 'node:test';
import assert from 'node:assert/strict';
import { getCarpoolDispatchCandidates, shouldShowExecutionCreateCandidate } from './executionCandidates.js';

test('hides a dispatch when primary execution is complete and no secondary execution is required', () => {
  assert.equal(shouldShowExecutionCreateCandidate({
    executionCount: 1,
    maxExecutionCount: 2,
    executionLinks: [{ slotNo: 1, status: 'completed' }],
  }), false);
});

test('keeps a dispatch visible while its secondary execution is unfinished', () => {
  assert.equal(shouldShowExecutionCreateCandidate({
    executionCount: 2,
    maxExecutionCount: 2,
    executionLinks: [{ slotNo: 1, status: 'completed' }, { slotNo: 2, status: 'in_progress' }],
  }), true);
});

test('hides a dispatch after both execution slots are complete', () => {
  assert.equal(shouldShowExecutionCreateCandidate({
    executionCount: 2,
    maxExecutionCount: 2,
    executionLinks: [{ slotNo: 1, status: 'completed' }, { slotNo: 2, status: 'completed' }],
  }), false);
});

test('allows a completed first-trip dispatch as a carpool candidate for the second trip', () => {
  const completedFirstTrip = {
    dispatchId: 10,
    dailyItineraryType: null,
    scheduledDate: '2026-12-20',
    nextExecutionSlot: 2,
    executionLinks: [{ slotNo: 1, status: 'completed' }],
  };

  assert.deepEqual(getCarpoolDispatchCandidates([completedFirstTrip], {
    executionDate: '2026-12-20',
    executionSlotNo: 2,
    linkedDispatchIds: new Set(),
  }), [completedFirstTrip]);
});

test('limits carpool candidates to same-day unlinked dispatches with the matching next slot', () => {
  const dispatches = [
    { dispatchId: 1, scheduledDate: '2026-12-20', nextExecutionSlot: 2 },
    { dispatchId: 2, scheduledDate: '2026-12-21', nextExecutionSlot: 2 },
    { dispatchId: 3, scheduledDate: '2026-12-20', nextExecutionSlot: 1 },
    { dispatchId: 4, scheduledDate: '2026-12-20', nextExecutionSlot: 2, dailyItineraryType: 'pickup' },
    { dispatchId: 5, scheduledDate: '2026-12-20', nextExecutionSlot: 2 },
  ];

  assert.deepEqual(getCarpoolDispatchCandidates(dispatches, {
    executionDate: '2026-12-20',
    executionSlotNo: 2,
    linkedDispatchIds: new Set([5]),
  }).map((dispatch) => dispatch.dispatchId), [1]);
});
