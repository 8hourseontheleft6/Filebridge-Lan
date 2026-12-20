import assert from 'node:assert/strict';
import test from 'node:test';

import {
  removeTrustedDevice,
  replaceTrustedDevice,
  shortFingerprint,
  trustedDeviceMeta,
} from './trustService.ts';

const DEVICE = {
  version: 1,
  fingerprint: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  publicKey: 'pk',
  name: 'Desk PC',
  pairedAt: 1_000,
  lastConnectedAt: null,
  autoConnect: true,
  permissions: ['files'],
};

test('short fingerprint groups the first 12 hex characters', () => {
  assert.equal(shortFingerprint(DEVICE.fingerprint), '0123 4567 89AB');
  assert.equal(shortFingerprint('bad'), 'BAD');
});

test('trusted device meta prefers the latest connection time', () => {
  const now = new Date(2026, 11, 20, 12, 0, 0).getTime();
  assert.match(trustedDeviceMeta(DEVICE, now), /^配对于/);
  assert.match(trustedDeviceMeta({ ...DEVICE, lastConnectedAt: now }, now), /^最近连接 今天 12:00:00$/);
});

test('trusted devices replace, prepend and remove without duplicates', () => {
  const other = { ...DEVICE, fingerprint: 'f'.repeat(64), name: 'Other', pairedAt: 2_000 };
  const inserted = replaceTrustedDevice([DEVICE], other);
  assert.deepEqual(inserted.map((item) => item.name), ['Other', 'Desk PC']);
  const updated = replaceTrustedDevice(inserted, { ...DEVICE, name: 'New name', lastConnectedAt: 3_000 });
  assert.equal(updated.length, 2);
  assert.equal(updated[0].name, 'New name');
  assert.deepEqual(removeTrustedDevice(updated, DEVICE.fingerprint).map((item) => item.name), ['Other']);
});
