import test from 'node:test';
import assert from 'node:assert/strict';
import { getOfficialCalendarResource, parseOfficialCalendarCsv } from '../src/workdayCalendar.js';

test('selects the official CSV calendar resource for a ROC year', () => {
  const resource = getOfficialCalendarResource({
    result: {
      distribution: [
        { resourceDescription: '115年政府行政機關辦公日曆表', resourceFormat: 'CSV', resourceDownloadUrl: 'https://example.test/115.csv' },
        { resourceDescription: '115年政府行政機關辦公日曆表_Google行事曆專用', resourceFormat: 'CSV', resourceDownloadUrl: 'https://example.test/google.csv' },
        { resourceDescription: '116年政府行政機關辦公日曆表', resourceFormat: 'CSV', resourceDownloadUrl: 'https://example.test/116.csv' },
      ],
    },
  }, 2026);

  assert.equal(resource.resourceDownloadUrl, 'https://example.test/115.csv');
});

test('parses official workday codes, holiday notes, and validates a complete leap year', () => {
  const rows = ['西元日期,星期,是否放假,備註'];
  for (let day = 1; day <= 366; day += 1) {
    const date = new Date(Date.UTC(2024, 0, day)).toISOString().slice(0, 10).replace(/-/g, '');
    rows.push(`${date},一,${day === 1 ? '2' : '0'},${day === 1 ? '"元旦,補假"' : ''}`);
  }
  const entries = parseOfficialCalendarCsv(`\uFEFF${rows.join('\r\n')}`, 2024);

  assert.equal(entries.length, 366);
  assert.deepEqual(entries[0], { date: '2024-01-01', isWorkday: false, note: '元旦,補假' });
  assert.deepEqual(entries[1], { date: '2024-01-02', isWorkday: true, note: '' });
});

test('rejects an incomplete official calendar rather than assuming weekdays', () => {
  assert.throws(
    () => parseOfficialCalendarCsv('西元日期,星期,是否放假,備註\n20260101,四,2,元旦', 2026),
    /資料不完整/,
  );
});
