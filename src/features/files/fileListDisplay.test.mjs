import assert from 'node:assert/strict';
import test from 'node:test';

import { hashPreview, latestUploadTime } from './fileListDisplay.ts';

test('a folder uses the latest valid member upload time', () => {
  assert.equal(latestUploadTime([{ createdAt: 1000 }, { createdAt: 3500 }, { createdAt: 2200 }]), 3500);
  assert.equal(latestUploadTime([{ createdAt: 0 }, { createdAt: Number.NaN }]), null);
  assert.equal(latestUploadTime([]), null);
});

test('hash preview is hidden by default and compact when enabled', () => {
  const hash = '0123456789abcdef'.repeat(4);
  assert.equal(hashPreview(hash, false), '');
  assert.equal(hashPreview(hash, true), '0123456789…');
  assert.equal(hashPreview('abc', true), 'abc');
  assert.equal(hashPreview('', true), '');
});
