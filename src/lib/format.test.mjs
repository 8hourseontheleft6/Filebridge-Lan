import assert from 'node:assert/strict';
import test from 'node:test';

import { formatUploadTime } from './format.ts';

const localTime = (...parts) => new Date(...parts).getTime();
const NOW = localTime(2026, 11, 13, 18, 0, 0);

test('upload time is shown in local time with seconds', () => {
  assert.equal(formatUploadTime(localTime(2026, 11, 13, 14, 32, 8), NOW), '今天 14:32:08');
  assert.equal(formatUploadTime(localTime(2026, 11, 12, 23, 59, 5), NOW), '昨天 23:59:05');
  assert.equal(formatUploadTime(localTime(2026, 11, 10, 9, 5, 6), NOW), '12月10日 09:05:06');
  assert.equal(formatUploadTime(localTime(2025, 11, 13, 14, 32, 8), NOW), '2025-12-13 14:32:08');
});

test('missing or invalid upload metadata is omitted', () => {
  assert.equal(formatUploadTime(0, NOW), '');
  assert.equal(formatUploadTime(-1, NOW), '');
  assert.equal(formatUploadTime(Number.NaN, NOW), '');
  assert.equal(formatUploadTime(Number.POSITIVE_INFINITY, NOW), '');
  assert.equal(formatUploadTime(NOW, Number.NaN), '');
});
