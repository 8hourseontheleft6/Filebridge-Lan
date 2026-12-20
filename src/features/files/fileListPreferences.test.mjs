import assert from 'node:assert/strict';
import test from 'node:test';

import {
  readShowHashes,
  SHOW_HASHES_STORAGE_KEY,
  writeShowHashes,
} from './fileListPreferences.ts';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

test('hash visibility defaults to hidden and persists a choice', () => {
  const storage = memoryStorage();
  assert.equal(readShowHashes(storage), false);
  writeShowHashes(storage, true);
  assert.equal(storage.values.get(SHOW_HASHES_STORAGE_KEY), 'true');
  assert.equal(readShowHashes(storage), true);
  writeShowHashes(storage, false);
  assert.equal(readShowHashes(storage), false);
});

test('unavailable or broken preference storage keeps hashes hidden', () => {
  const broken = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('denied'); },
  };
  assert.equal(readShowHashes(null), false);
  assert.equal(readShowHashes(broken), false);
  assert.equal(readShowHashes(memoryStorage({ [SHOW_HASHES_STORAGE_KEY]: 'unexpected' })), false);
  assert.doesNotThrow(() => writeShowHashes(broken, true));
});
