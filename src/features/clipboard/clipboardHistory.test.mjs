import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clipboardHistoryPreview,
  groupClipboardHistoryByDevice,
} from './clipboardHistory.ts';

const entry = (id, deviceId, name, time, source = 'phone') => ({
  id,
  text: `text-${id}`,
  hash: id,
  source,
  sourceDevice: { id: deviceId, name, kind: source === 'desktop' ? 'local' : 'browser' },
  firstSeenAt: time,
  lastSeenAt: time,
});

test('history groups by device, keeps newest order and single-device fallback', () => {
  const items = [
    entry('a', 'desktop-1', 'Office PC', 300),
    entry('b', 'browser-1', '浏览器 A1B2', 200),
    entry('c', 'desktop-1', 'Office PC', 100),
  ];
  const groups = groupClipboardHistoryByDevice(items);
  assert.deepEqual(groups.map((group) => group.id), ['desktop-1', 'browser-1']);
  assert.equal(groups[0].latest.id, 'a');
  assert.deepEqual(groups[0].items.map((item) => item.id), ['a', 'c']);
  assert.equal(groupClipboardHistoryByDevice([]).length, 0);
  assert.equal(groupClipboardHistoryByDevice([items[1]])[0].name, '浏览器 A1B2');
});

test('preview normalizes line endings and caps long text', () => {
  assert.equal(clipboardHistoryPreview('a\r\nb', 10), 'a\nb');
  assert.equal(clipboardHistoryPreview('123456', 4), '1234…');
});
