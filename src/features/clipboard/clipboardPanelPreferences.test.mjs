import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CLIPBOARD_HISTORY_COLLAPSED_STORAGE_KEY,
  readClipboardHistoryCollapsed,
  writeClipboardHistoryCollapsed,
} from './clipboardPanelPreferences.ts';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

test('clipboard history defaults to expanded and remembers collapse', () => {
  const storage = memoryStorage();
  assert.equal(readClipboardHistoryCollapsed(storage), false);
  writeClipboardHistoryCollapsed(storage, true);
  assert.equal(storage.values.get(CLIPBOARD_HISTORY_COLLAPSED_STORAGE_KEY), 'true');
  assert.equal(readClipboardHistoryCollapsed(storage), true);
  writeClipboardHistoryCollapsed(storage, false);
  assert.equal(readClipboardHistoryCollapsed(storage), false);
});

test('legacy whole-panel preference carries over to clipboard history', () => {
  const storage = memoryStorage({ filebridge_clipboard_panel_collapsed: 'true' });
  assert.equal(readClipboardHistoryCollapsed(storage), true);
  writeClipboardHistoryCollapsed(storage, false);
  assert.equal(readClipboardHistoryCollapsed(storage), false);
});

test('unavailable or broken preference storage keeps the history expanded', () => {
  const broken = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('denied'); },
  };
  assert.equal(readClipboardHistoryCollapsed(null), false);
  assert.equal(readClipboardHistoryCollapsed(broken), false);
  assert.equal(readClipboardHistoryCollapsed(memoryStorage({ [CLIPBOARD_HISTORY_COLLAPSED_STORAGE_KEY]: 'unexpected' })), false);
  assert.doesNotThrow(() => writeClipboardHistoryCollapsed(broken, true));
});
