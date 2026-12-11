import test from 'node:test';
import assert from 'node:assert/strict';
import { sortMedicalInstitutions } from './medicalInstitutionSort.js';

test('prioritizes the requested hospitals and keeps their branches together', () => {
  const institutions = [
    { id: 1, name: '彰基-教研大樓' },
    { id: 2, name: '部彰' },
    { id: 3, name: '秀傳-總院' },
    { id: 4, name: '彰基' },
    { id: 5, name: '漢基' },
    { id: 6, name: '秀傳' },
    { id: 7, name: '彰基-總院' },
  ];

  assert.deepEqual(sortMedicalInstitutions(institutions).map(({ name }) => name), [
    '彰基',
    '彰基-教研大樓',
    '彰基-總院',
    '秀傳',
    '秀傳-總院',
    '漢基',
    '部彰',
  ]);
});

test('sorts other institutions by name length without mutating the input', () => {
  const institutions = [
    { id: 1, name: '長名稱醫院' },
    { id: 2, name: '短院' },
    { id: 3, name: '中醫院' },
  ];

  assert.deepEqual(sortMedicalInstitutions(institutions).map(({ name }) => name), ['短院', '中醫院', '長名稱醫院']);
  assert.deepEqual(institutions.map(({ name }) => name), ['長名稱醫院', '短院', '中醫院']);
});
