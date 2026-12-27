import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CLIPBOARD_COLLAPSED_STORAGE_KEY,
  readClipboardCollapsed,
  writeClipboardCollapsed,
} from './clipboardPanelPreferences.ts';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

test('clipboard panel defaults to expanded and remembers collapse', () => {
  const storage = memoryStorage();
  assert.equal(readClipboardCollapsed(storage), false);
  writeClipboardCollapsed(storage, true);
  assert.equal(storage.values.get(CLIPBOARD_COLLAPSED_STORAGE_KEY), 'true');
  assert.equal(readClipboardCollapsed(storage), true);
  writeClipboardCollapsed(storage, false);
  assert.equal(readClipboardCollapsed(storage), false);
});

test('unavailable or broken preference storage keeps the panel expanded', () => {
  const broken = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('denied'); },
  };
  assert.equal(readClipboardCollapsed(null), false);
  assert.equal(readClipboardCollapsed(broken), false);
  assert.equal(readClipboardCollapsed(memoryStorage({ [CLIPBOARD_COLLAPSED_STORAGE_KEY]: 'unexpected' })), false);
  assert.doesNotThrow(() => writeClipboardCollapsed(broken, true));
});
