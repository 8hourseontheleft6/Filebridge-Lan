import assert from 'node:assert/strict';
import test from 'node:test';

import { collectDroppedEntries } from './folderDrop.ts';

function fileEntry(name, fullPath, content = 'x') {
  return {
    isFile: true,
    isDirectory: false,
    name,
    fullPath,
    file: (success) => success(new File([content], name)),
  };
}

function directoryEntry(name, fullPath, batches) {
  return {
    isFile: false,
    isDirectory: true,
    name,
    fullPath,
    createReader() {
      let index = 0;
      return {
        readEntries(success) {
          success(batches[index++] || []);
        },
      };
    },
  };
}

test('loose dropped files keep the normal file path', async () => {
  const result = await collectDroppedEntries([
    fileEntry('a.txt', '/a.txt', 'a'),
    fileEntry('b.txt', '/b.txt', 'bb'),
  ]);
  assert.equal(result.kind, 'files');
  assert.deepEqual(result.files.map((file) => file.name), ['a.txt', 'b.txt']);
});

test('dropped folder walks paginated entries and preserves root-relative paths', async () => {
  const progress = [];
  const root = directoryEntry('资料', '/资料', [[
    fileEntry('readme.txt', '/资料/readme.txt', '123'),
    directoryEntry('子目录', '/资料/子目录', [[
      fileEntry('note.txt', '/资料/子目录/note.txt', '12345'),
      fileEntry('deep.txt', '/资料/子目录/deep.txt', '1'),
    ], []]),
  ], [
    fileEntry('tail.txt', '/资料/tail.txt', '12'),
  ], []]);
  const result = await collectDroppedEntries([root], (item) => progress.push(item));
  assert.equal(result.kind, 'folder');
  assert.equal(result.rootName, '资料');
  assert.deepEqual(result.files.map((file) => file.webkitRelativePath), [
    '资料/readme.txt',
    '资料/子目录/note.txt',
    '资料/子目录/deep.txt',
    '资料/tail.txt',
  ]);
  assert.equal(result.bytes, 11);
  assert.equal(progress.at(-1).count, 4);
});

test('mixed or multiple dropped folders are rejected before upload', async () => {
  await assert.rejects(
    () => collectDroppedEntries([
      fileEntry('a.txt', '/a.txt'),
      directoryEntry('dir', '/dir', [[]]),
    ]),
    /分次拖入/,
  );
  await assert.rejects(
    () => collectDroppedEntries([
      directoryEntry('a', '/a', [[]]),
      directoryEntry('b', '/b', [[]]),
    ]),
    /一次拖入一个文件夹/,
  );
});
