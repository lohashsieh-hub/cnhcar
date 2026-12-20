import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldShowExecutionCreateCandidate } from './executionCandidates.js';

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
