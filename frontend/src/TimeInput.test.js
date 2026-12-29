import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTaipeiClock, normalizeClockInput, normalizeClockRangeInput } from './timeInput.js';

test('formats timezone-aware timestamps as Taipei wall-clock time', () => {
  assert.equal(formatTaipeiClock('2026-12-22T04:00:00.000Z'), '12:00');
  assert.equal(formatTaipeiClock('2026-12-22T04:48:00.000Z'), '12:48');
  assert.equal(formatTaipeiClock('2026-12-22 12:00:00'), '12:00');
  assert.equal(formatTaipeiClock('12:00:00'), '12:00');
});

test('normalizes numeric and colon-formatted clocks to HH:mm', () => {
  assert.equal(normalizeClockInput('0930'), '09:30');
  assert.equal(normalizeClockInput('9'), '');
  assert.equal(normalizeClockInput('09:30'), '09:30');
  assert.equal(normalizeClockInput('24:00'), '');
  assert.equal(normalizeClockInput('0960'), '');
});

test('normalizes numeric time ranges and keeps invalid ranges empty', () => {
  assert.equal(normalizeClockRangeInput('0930-1030'), '09:30–10:30');
  assert.equal(normalizeClockRangeInput('09:30–10:30'), '09:30–10:30');
  assert.equal(normalizeClockRangeInput('0930-2460'), '');
  assert.equal(normalizeClockRangeInput('0930'), '');
});
