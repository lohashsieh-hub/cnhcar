import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldShowExecutionCreateCandidate } from './executionCandidates.js';

test('hides a dispatch only when its execution limit is full and every execution is complete', () => {
  assert.equal(shouldShowExecutionCreateCandidate({
    executionCount: 2,
    maxExecutionCount: 2,
    executionLinks: [{ status: 'completed' }, { status: 'completed' }],
  }), false);
  assert.equal(shouldShowExecutionCreateCandidate({
    executionCount: 2,
    maxExecutionCount: 2,
    executionLinks: [{ status: 'completed' }, { status: 'in_progress' }],
  }), true);
  assert.equal(shouldShowExecutionCreateCandidate({
    executionCount: 1,
    maxExecutionCount: 2,
    executionLinks: [{ status: 'completed' }],
  }), true);
});
